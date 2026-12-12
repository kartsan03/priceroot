import { CallCapError, cgUrl, responseEvidence } from './http.ts';
import type { DataClient } from './http.ts';
import { numberOrNull, seconds } from './types.ts';
import type { Event, ListedCoin, Progress, RecordRow } from './types.ts';

export const EXCLUDED_MINTS = new Set([
  'So11111111111111111111111111111111111111111', // native SOL
  'So11111111111111111111111111111111111111112', // wrapped SOL
  '11111111111111111111111111111111', // native SOL as reported by CoinGecko wallet transfers (system program id)
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
]);
const DAY = 86_400;

// Both public API and application intervals are UTC, half-open [from, to).
/** CoinGecko range params accept `YYYY-MM-DDTHH:MM` (UTC); full ISO strings with seconds are rejected. */
export const cgTime = (sec: number): string => new Date(sec * 1000).toISOString().slice(0, 16);

export function windows(from: string, to: string): Array<[number, number]> {
  const start = seconds(from), end = seconds(to);
  if (start >= end) throw new Error('--from must precede --to');
  const result: Array<[number, number]> = [];
  for (let at = start; at < end; at += 30 * DAY) result.push([at, Math.min(end, at + 30 * DAY)]); // API rejects windows over 30 days
  return result;
}

export async function* pages(http: DataClient, path: string, params: Record<string, string | number>): AsyncGenerator<RecordRow[]> {
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const query = { ...params, per_page: 300, cursor };
    const page = await http.cg(path, query);
    if (!Array.isArray(page.data) || page.data.some((r: any) => !r.id || !r.attributes)) throw new Error('Invalid CoinGecko page');
    yield page.data.map((r: RecordRow) => ({ ...r, source_url: cgUrl(path, query), source_fetched_at: responseEvidence(http, path, query)[0]?.fetched_at }));
    const next = page.meta?.next_cursor;
    if (next != null && typeof next !== 'string') throw new Error('Invalid pagination cursor');
    cursor = next || undefined;
    if (cursor && seen.has(cursor)) throw new Error('CoinGecko repeated a pagination cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
}

export function candidates(trades: RecordRow[], transfers: RecordRow[], listed: Set<string>): Event[] {
  const known = (mint: string) => listed.has(mint) || EXCLUDED_MINTS.has(mint);
  const result = new Map<string, Event>();
  // A receipt inside a swap that has a priced (listed) side is valued through that side by tax tools: not a missing price.
  const pricedSwapTx = new Set(trades.filter(t => known(t.attributes.from_token_address) || known(t.attributes.to_token_address)).map(t => t.attributes.tx_hash));
  for (const row of transfers) {
    const a = row.attributes;
    if (a.direction !== 'in' || !a.token_address || known(a.token_address) || pricedSwapTx.has(a.tx_hash)) continue;
    // A zero-amount incoming transfer (address-poisoning dust) has nothing to value.
    if (String(a.amount).trim() !== '' && Number(a.amount) === 0) continue;
    if (!(Number(a.amount) > 0) || !Number.isFinite(Number(a.amount)) || !a.tx_hash || !Number.isFinite(Date.parse(a.block_timestamp))) throw new Error('Malformed receipt');
    result.set(`receipt:${row.id}`, { id: `receipt:${row.id}`, kind: 'receipt', time: a.block_timestamp,
      mint: a.token_address, symbol: a.symbol || a.token_address, amount: String(a.amount),
      counterparty: a.from_address || null, tx_hash: a.tx_hash, source_url: row.source_url, source_fetched_at: row.source_fetched_at });
  }
  for (const row of trades) {
    const a = row.attributes;
    if (!a.from_token_address || !a.to_token_address || known(a.from_token_address) || known(a.to_token_address)) continue;
    // Each unknown leg needs its own per-token custom rate. Merge a matching incoming receipt.
    for (const leg of ['from', 'to']) {
      const mint = a[`${leg}_token_address`], amount = a[`${leg}_token_amount`];
      if (!(Number(amount) > 0) || !Number.isFinite(Number(amount)) || !a.tx_hash || !Number.isFinite(Date.parse(a.block_timestamp))) throw new Error('Malformed swap');
      if ([...result.values()].some(e => e.tx_hash === a.tx_hash && e.mint === mint)) continue;
      const id = `swap:${row.id}:${leg}`;
      result.set(id, { id, kind: 'swap', time: a.block_timestamp, mint,
        symbol: a[`${leg}_token_symbol`] || mint, amount: String(amount), counterparty: a.pool_address || null, tx_hash: a.tx_hash, source_url: row.source_url, source_fetched_at: row.source_fetched_at });
    }
  }
  return [...result.values()].sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
}

export function tradePrice(row: RecordRow, mint: string): { price: number; amount: number } | null {
  const a = row.attributes;
  if (a.is_anomalous) return null;
  const leg = a.from_token_address === mint ? 'from' : a.to_token_address === mint ? 'to' : null;
  if (!leg) return null;
  const amount = numberOrNull(a[`${leg}_token_amount`]);
  const direct = numberOrNull(a[`price_${leg}_in_usd`]);
  const volume = numberOrNull(a.volume_in_usd);
  const other = leg === 'from' ? 'to' : 'from';
  const otherPrice = numberOrNull(a[`price_${other}_in_usd`]);
  const otherAmount = numberOrNull(a[`${other}_token_amount`]);
  const price = direct && direct > 0 ? direct : amount && volume && volume > 0 ? volume / amount : amount && otherPrice && otherPrice > 0 && otherAmount ? otherPrice * otherAmount / amount : null;
  return amount && amount > 0 && price && price > 0 && Number.isFinite(price) ? { price, amount } : null;
}

export type Extraction = {
  events: Event[]; trades: RecordRow[]; transfers: RecordRow[]; coins: ListedCoin[];
  complete: boolean; warnings: string[]; from: string; to: string;
};

export async function extractEvents(http: DataClient, wallet: string, from: string, to: string, progress: Progress = () => {}): Promise<Extraction> {
  const intervals = windows(from, to);
  const coins = await http.cg('/coins/list', { include_platform: 'true' }, DAY * 1000);
  if (!Array.isArray(coins) || coins.some(c => !c.id || !c.platforms)) throw new Error('Invalid CoinGecko coin list');
  const listed = new Set<string>(coins.map((c: ListedCoin) => c.platforms.solana).filter(Boolean));
  const trades = new Map<string, RecordRow>(), transfers = new Map<string, RecordRow>();
  let complete = true;
  const warnings: string[] = [];
  try {
    for (const [start, end] of intervals) {
      for (const type of ['trades', 'transfers'] as const) {
        const path = `/onchain/networks/solana/wallets/${encodeURIComponent(wallet)}/${type}`;
        const params: Record<string, string | number> = { from: cgTime(start), to: cgTime(end) };
        if (type === 'transfers') params.direction = 'in';
        for await (const rows of pages(http, path, params)) {
          for (const row of rows) {
            const at = seconds(row.attributes.block_timestamp);
            if (at >= start && at < end) (type === 'trades' ? trades : transfers).set(row.id, row);
          }
          progress({ type: 'extraction', stream: type, fetched: type === 'trades' ? trades.size : transfers.size, calls: http.calls });
        }
      }
    }
  } catch (error) {
    if (!(error instanceof CallCapError)) throw error;
    complete = false;
    warnings.push('CoinGecko call cap interrupted extraction; additional events may remain undiscovered.');
  }
  if (http.fixtureMode) warnings.push('Offline collection scope: newest receipt per mint plus swaps with two unlisted sides, capped at 40 events per wallet.');
  return { events: http.fixtureMode ? recordedCandidates([...trades.values()], [...transfers.values()], listed) : candidates([...trades.values()], [...transfers.values()], listed), trades: [...trades.values()],
    transfers: [...transfers.values()], coins, complete, warnings, from, to };
}

// Match the recorded collector's sampling, preserving wallet-trade order and newest receipt per mint.
export function recordedCandidates(trades: RecordRow[], transfers: RecordRow[], listed: Set<string>): Event[] {
  const seen = new Set<string>();
  const receipts = candidates(trades, transfers, listed).filter(e => e.kind === 'receipt')
    .sort((a, b) => b.time.localeCompare(a.time)).filter(e => {
      if (seen.has(e.mint)) return false;
      seen.add(e.mint); return true;
    });
  const swaps = trades.flatMap(row => candidates([row], [], listed));
  return [...receipts, ...swaps].slice(0, 40);
}
