import { createHash } from 'node:crypto';
import { canonicalJson } from '../web/receipt.js';
import { address } from './parse.ts';

// One pasted Solana transaction in, one recovered price (or a refusal) out, with a SHA-256 over the canonical answer
// so the page can recheck it and show what one changed digit does.
export const RECOVERY_VERSION = 'priceroot.recovery.v1';
export const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';

const explorer = /^https:\/\/(?:www\.)?(?:solscan\.io|explorer\.solana\.com|solana\.fm|orb\.helius\.dev)\/tx\/([1-9A-HJ-NP-Za-km-z]{64,88})(?:[/?#].*)?$/;
export type RecoverInput = { ok: true; signature: string } | { ok: false; error: string };
export function parseSignature(text: unknown): RecoverInput {
  if (typeof text !== 'string' || !text.trim() || text.length > 512) return { ok: false, error: 'Paste a Solana transaction signature' };
  const value = text.trim(), signature = explorer.exec(value)?.[1] ?? value;
  if (address(signature, 64)) return { ok: true, signature };
  if (address(signature)) return { ok: false, error: 'That is a token or wallet address; paste a transaction signature' };
  return { ok: false, error: 'Paste a Solana transaction signature' };
}

export type Recovery = {
  kind: typeof RECOVERY_VERSION; source: 'live' | 'recorded'; signature: string; wallet: string | null; mint: string | null;
  symbol: string | null; time: string | null; amount: string | null; quantity: Quantity | null; category: string | null;
  tier: { tier: string; result_type: string; price_usd: number | null; band: [number, number] | null; cause: string | null;
    reason: string; confidence: number; details: unknown };
  evidence: Array<{ url: string; fetched_at: string }>; coingecko_calls: number; issued_at: string;
  note?: string; sha256: string;
};
// The token quantity in the unit tier.price_usd is quoted per. A Token-2022 scaled-UI mint shows (and the engine prices) one
// UI unit, the unscaled balance change times the mint's multiplier; `amount` stays the unscaled change read from the transaction.
// A counter-leg price was divided by details.token_amount, so that is its quantity. Unknown multiplier: no quantity.
export type Quantity = { amount: string; unit: 'UI'; multiplier: number };
export function uiQuantity(tier: any, amount: string | null, mint: string | null, trace: any[] = []): Quantity | null {
  const scale = trace.find(t => t?.tool === 'scaled_amount_check' && t.input?.mint === mint && t.result?.status === 'ok')?.result;
  const multiplier = [tier?.details?.multiplier, scale?.multiplier].map(Number).find(m => Number.isFinite(m) && m > 0) ?? null;
  const counted = Number(tier?.details?.token_amount);
  if (tier?.tier === 'counter_leg' && Number.isFinite(counted) && counted > 0) return { amount: String(counted), unit: 'UI', multiplier: multiplier ?? 1 };
  if (amount == null || !Number.isFinite(Number(amount)) || multiplier === null) return null;
  return { amount: multiplier === 1 ? amount : String(Number(amount) * multiplier), unit: 'UI', multiplier };
}
export const recoverySha256 = (body: Omit<Recovery, 'sha256'>) => createHash('sha256').update(canonicalJson(body)).digest('hex');

export function recovery(source: Recovery['source'], signature: string, found: {
  tier: any; wallet?: string | null; mint?: string | null; symbol?: string | null; time?: string | null; amount?: string | null;
  category?: string | null; evidence?: Array<{ url: string; fetched_at: string }>; coingecko_calls?: number; note?: string; trace?: any[];
}, now = Date.now): Recovery {
  const t = found.tier, evidence = new Map<string, string>();
  for (const item of [...(found.evidence ?? []), ...(t.evidence ?? [])]) if (item?.url && !evidence.has(item.url)) evidence.set(item.url, item.fetched_at);
  const body = JSON.parse(JSON.stringify({
    kind: RECOVERY_VERSION, source, signature, wallet: found.wallet || null, mint: found.mint || null,
    symbol: found.symbol && found.symbol !== found.mint ? found.symbol : null, time: found.time ?? null, amount: found.amount ?? null,
    quantity: uiQuantity(t, found.amount ?? null, found.mint || null, found.trace), category: found.category ?? null,
    tier: { tier: t.tier, result_type: t.result_type, price_usd: t.price_usd ?? null, band: t.band ?? null, cause: t.cause ?? null,
      reason: t.reason, confidence: t.confidence ?? 0, details: t.details ?? null },
    evidence: [...evidence].map(([url, fetched_at]) => ({ url, fetched_at })), coingecko_calls: found.coingecko_calls ?? 0,
    issued_at: new Date(now()).toISOString(), note: found.note,
  }));
  return { ...body, sha256: recoverySha256(body) };
}

// The answer from ask() for a transaction signature, reduced to what a person reads first plus its evidence.
export function fromAsk(result: any, signature: string, calls: number, symbol: string | null = null, now = Date.now): Recovery {
  const row = result.rows?.[0], event = row?.event;
  return recovery('live', signature, { tier: result.tier, wallet: result.wallet, mint: result.mint ?? event?.mint ?? null,
    symbol: symbol ?? (event?.symbol !== event?.mint ? event?.symbol : null), time: event?.time ?? null, amount: event?.amount ?? null,
    trace: result.trace, category: row?.classification?.category ?? null, coingecko_calls: calls }, now);
}

// A packed case from web/cases replayed when the server has no live data access, or when live upstreams fail;
// the note (inside the hashed body) says why it was replayed.
export function fromCase(record: any, signature: string, symbol: string | null = null, now = Date.now, note?: string): Recovery {
  return recovery('recorded', signature, { tier: record.tier, wallet: record.wallet, mint: record.mint, symbol, time: record.time,
    amount: record.trace?.find((t: any) => t.tool === 'tx_details')?.result?.wallet_token_changes?.find((b: any) => b.mint === record.mint)?.amount ?? null,
    trace: record.trace, category: record.trace?.find((t: any) => t.tool === 'tx_details')?.result?.category ?? null, evidence: record.evidence,
    coingecko_calls: record.coingecko_calls ?? 0, note }, now);
}
