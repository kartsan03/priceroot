import { cgUrl, HttpError, responseEvidence } from '../http.ts';
import type { DataClient, Query } from '../http.ts';
import { cgTime, tradePrice } from '../events.ts';
import { filterSuspect, lookalikes, median } from '../causes.ts';
import { numberOrNull, poolLink, seconds } from '../types.ts';
import type { Evidence, ListedCoin, RecordRow } from '../types.ts';

export const TRADE_WINDOWS = [60, 300, 1800];
export const K = 5;
export const SPREAD_LIMIT = 1.5;
const tokenPath = (mint: string) => `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}`;
async function optional(http: DataClient, path: string, params: Query = {}) {
  try { return await http.cg(path, params); }
  catch (error) { if (error instanceof HttpError && error.status === 404) return null; throw error; }
}
export async function pools(http: DataClient, mint: string, method: 'v1' | 'v2' = 'v2', allPages = false) {
  const path = tokenPath(mint) + '/pools', rows: any[] = [], evidence: Evidence[] = [];
  const seen = new Set<string>();
  let complete = false, pages = 0;
  for (let page = 1; page <= (method === 'v1' ? 1 : allPages ? 50 : 10); page++) {
    const params = { page }, data = await optional(http, path, params);
    evidence.push(...responseEvidence(http, path, params)); pages++;
    if (data && !Array.isArray(data.data)) throw new Error('Invalid pool response');
    // A missing list is not proof that all pools were enumerated.
    if (!data) break;
    if (data.data.some((r: any) => seen.has(r.id))) throw new Error('Repeated pool pagination');
    data.data.forEach((r: any) => seen.add(r.id));
    rows.push(...data.data.map((r: any) => ({ ...r, source_fetched_at: evidence.at(-1)?.fetched_at })));
    if (data.data.length < 20) { complete = true; break; }
  }
  return { pools: rows.map((row: any) => {
    const a = row.attributes, address = a?.address || row.id.replace(/^solana_/, '');
    if (!address || !a) throw new Error('Invalid pool');
    const side = row.relationships?.base_token?.data?.id === `solana_${mint}` ? 'base' :
      row.relationships?.quote_token?.data?.id === `solana_${mint}` ? 'quote' : null;
    return { address, reserve_usd: numberOrNull(a.reserve_in_usd), created_at: a.pool_created_at || null, url: poolLink(address),
      ...(method === 'v2' ? { name: a.name ?? null, volume_24h_usd: numberOrNull(a.volume_usd?.h24),
        price_usd: side ? numberOrNull(a[`${side}_token_price_usd`]) : null, fetched_at: row.source_fetched_at ?? null } : {}) };
  }), complete, pages, source_url: cgUrl(path, { page: 1 }), evidence };
}
export async function token_profile(http: DataClient, mint: string, coins: ListedCoin[] = [], symbol = '', method: 'v1' | 'v2' = 'v2') {
  const path = tokenPath(mint) + '/info', data = await optional(http, path);
  const evidence = responseEvidence(http, path);
  if (!data) {
    const matches = lookalikes(mint, symbol, coins);
    if (matches.length) evidence.push(...responseEvidence(http, '/coins/list', { include_platform: 'true' }));
    return { status: 'not_indexed', mint, symbol, pools: [], lookalike_of: matches, evidence, source_urls: evidence.map(e => e.url) };
  }
  const a = data.data?.attributes;
  if (!a || typeof a !== 'object') throw new Error('Invalid token info');
  if (a.address && a.address !== mint) throw new Error('Token info mint mismatch');
  const top = await pools(http, mint, method);
  return { status: 'indexed', mint, name: a.name || null, symbol: a.symbol || symbol,
    coingecko_coin_id: a.coingecko_coin_id || null, pools: top.pools, pool_list_complete: top.complete, pool_list_pages: top.pages,
    lookalike_of: lookalikes(mint, a.symbol || symbol, coins), evidence: [...evidence, ...top.evidence],
    source_urls: [cgUrl(path), top.source_url] };
}
export async function price_at(http: DataClient, mint: string, time: string) {
  const at = seconds(time), evidence: Evidence[] = [], all: number[][] = [], observed: Array<{ time: number; end: number }> = [];
  const closes: any[] = [];
  let selected: { candle: number[]; interval: string } | null = null;
  // Fetch both to establish observed coverage even if the minute sample starts after the event.
  for (const [interval, duration, before, limit] of [['minute', 60, at + 3600, 120], ['hour', 3600, at + 21601, 48]] as const) {
    const path = tokenPath(mint) + '/ohlcv/' + interval;
    const params = { before_timestamp: before, limit, currency: 'usd', include_inactive_source: 'true' };
    const data = await optional(http, path, params);
    evidence.push(...responseEvidence(http, path, params));
    if (!data) continue;
    const candles = data.data?.attributes?.ohlcv_list;
    if (!Array.isArray(candles)) throw new Error('Invalid candle response');
    if (data.meta?.base?.address && data.meta.base.address !== mint) throw new Error('Candle mint mismatch');
    if (candles.some((c: any) => !Array.isArray(c) || c.length < 6 || c.slice(0, 6).some((v: any) => numberOrNull(v) === null))) throw new Error('Malformed candle');
    const valid = candles.map((c: any[]) => c.slice(0, 6).map(Number)).filter((c: number[]) =>
      c[3] > 0 && c[2] >= c[3] && c[1] >= c[3] && c[1] <= c[2] && c[4] >= c[3] && c[4] <= c[2] && c[5] >= 0);
    closes.push(...valid.map(c => ({ price_usd: c[4], candle_time: c[0], closed_at: c[0] + duration, interval })));
    all.push(...valid); observed.push(...valid.map(c => ({ time: c[0], end: c[0] + duration })));
    const candle = valid.find((c: number[]) => c[0] <= at && at < c[0] + duration);
    if (!selected && candle) selected = { candle, interval };
  }
  const c = selected?.candle;
  return { closes, low: c?.[3] ?? null, high: c?.[2] ?? null, mid_usd: c ? (c[3] + c[2]) / 2 : null,
    interval: selected?.interval ?? null, candle_time: c ? new Date(c[0] * 1000).toISOString() : null,
    candle_times: all.map(c => c[0]), stale: !selected && observed.length > 0 && observed.every(c => c.end <= at),
    latest_observed_candle: observed.length ? Math.max(...observed.map(c => c.time)) : null, evidence, source_urls: evidence.map(e => e.url),
    pool_provenance: 'Token OHLCV aggregates upstream sources, including inactive pools; individual source pools are not identified.' };
}
// blind > 0 hides every trade within ±blind s of the event (held-out evaluation: the market truth comes from those trades).
export async function trades_near(http: DataClient, mint: string, time: string, excludeTx?: string, half = 60, blind = 0, normalize?: (rows: RecordRow[]) => Promise<any>, maxPages = 3, beforeOnly = false) {
  const at = beforeOnly ? Date.parse(time) / 1000 : seconds(time), path = tokenPath(mint) + '/trades/range';
  // CoinGecko rejects a range that ends in the future (400), which a quote checked "now" would ask for.
  const base = { from: cgTime(at - half), to: cgTime(Math.min(beforeOnly ? at - 2 + 60 : at + half + 60, Math.floor(Date.now() / 1000))), per_page: 300 };
  const evidence: Evidence[] = [], rows = new Map<string, RecordRow>(), cursors = new Set<string>();
  let cursor: string | undefined, sampled = false;
  for (let page = 0; page < maxPages; page++) {
    const params = { ...base, cursor }, data = await optional(http, path, params);
    const source = responseEvidence(http, path, params);
    evidence.push(...source);
    if (!data) break;
    if (!Array.isArray(data.data)) throw new Error('Invalid trade response');
    for (const r of data.data) {
      if (!r.id || !r.attributes) throw new Error('Invalid trade');
      const stamp = Date.parse(r.attributes.block_timestamp) / 1000;
      if (!Number.isFinite(stamp)) throw new Error('Invalid trade timestamp');
      if (r.attributes.tx_hash !== excludeTx && Math.abs(stamp - at) <= half && (!beforeOnly || stamp < at - 2) && (blind <= 0 || Math.abs(stamp - at) > blind)) rows.set(r.id,
        { ...r, source_url: cgUrl(path, params), source_fetched_at: source[0]?.fetched_at });
    }
    const next = data.meta?.next_cursor;
    if (next != null && typeof next !== 'string') throw new Error('Invalid pagination cursor');
    cursor = next || undefined;
    sampled = Boolean(cursor);
    if (!cursor) break;
    if (cursors.has(cursor)) throw new Error('CoinGecko repeated a pagination cursor');
    cursors.add(cursor);
  }
  const original = [...rows.values()], units = normalize ? await normalize(original) : { rows: original };
  const { rows: normalized, evidence: unitEvidence = [], ...unitDetails } = units;
  return { ...summarizeTrades(normalized, mint, time, half), ...unitDetails, observed_count: original.length,
    sampled, excluded_tx: excludeTx ?? null, evidence: [...evidence, ...unitEvidence], source_urls: evidence.map(e => e.url) };
}
function summarizeTrades(raw: RecordRow[], mint: string, time: string, half: number) {
  const at = seconds(time), filtered = filterSuspect(raw, mint);
  const nearest = filtered.rows.map(row => ({ row, quote: tradePrice(row, mint), offset: Math.abs(seconds(row.attributes.block_timestamp) - at) }))
    .filter(x => x.quote).sort((a, b) => a.offset - b.offset || a.row.id.localeCompare(b.row.id)).slice(0, K);
  const prices = nearest.map(x => x.quote!.price), spread = prices.length ? Math.max(...prices) / Math.min(...prices) : null;
  const distance = nearest.length ? Math.max(...nearest.map(x => x.offset)) : null;
  const failed = [nearest.length < 3 ? 'count < 3' : null, distance !== null && distance > half ? 'distance exceeds window' : null,
    spread !== null && spread > SPREAD_LIMIT ? `spread ${spread.toFixed(3)} > ${SPREAD_LIMIT}` : null].filter(Boolean);
  return { mint, half_width_seconds: half, raw_rows: raw, observed_count: raw.length, nearest: nearest.map(x => x.row),
    count: nearest.length, median_usd: prices.length ? median(prices) : null, spread, max_offset_seconds: distance,
    accepted: failed.length === 0, failed_checks: failed, dropped_pools: filtered.dropped,
    pools: [...new Set<string>(nearest.map(x => x.row.attributes.pool_address).filter(Boolean))],
  };
}
