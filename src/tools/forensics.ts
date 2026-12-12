import { NATIVE_SOL } from '../classify.ts';
import { HttpError, responseEvidence } from '../http.ts';
import type { DataClient } from '../http.ts';
import type { Event, ListedCoin, Tier } from '../types.ts';
import { seconds } from '../types.ts';

export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const WSOL = 'So11111111111111111111111111111111111111112';
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';

// Port of the reviewed mint parser's scaledUiAmountConfig checks. Unknown never means multiplier 1.
export function mintMultiplier(data: any, at: number) {
  const account = data?.result?.value, parsed = account?.data?.parsed, info = parsed?.info;
  const unknown = { status: 'unknown', multiplier: null as number | null };
  if (data?.error || !account || parsed?.type !== 'mint' || !info ||
    info.isInitialized !== undefined && info.isInitialized !== true) return unknown;
  if (account.owner !== TOKEN_2022 && !(account.owner == null && account.data?.program === 'spl-token-2022')) {
    return account.owner === 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' || account.owner == null && account.data?.program === 'spl-token' ? { status: 'ok', multiplier: 1 } : unknown;
  }
  if (info.extensions !== undefined && !Array.isArray(info.extensions)) return unknown;
  let multiplier = 1, seen = false;
  for (const ext of info.extensions ?? []) {
    if (!ext || typeof ext.extension !== 'string' || !ext.extension.trim() || ext.extension === 'unparseableExtension' ||
      !ext.state || typeof ext.state !== 'object' || Array.isArray(ext.state)) return unknown;
    if (ext.extension !== 'scaledUiAmountConfig') continue;
    if (seen) return unknown; seen = true;
    const s = ext.state, valid = (v: any) => typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) && Number(v) > 0;
    if (!('authority' in s) || s.authority !== null && (typeof s.authority !== 'string' || !s.authority.trim()) || !valid(s.multiplier)) return unknown;
    if (s.newMultiplier != null && !valid(s.newMultiplier) || s.newMultiplierEffectiveTimestamp != null && !Number.isSafeInteger(s.newMultiplierEffectiveTimestamp)) return unknown;
    if ((s.newMultiplier != null) !== (s.newMultiplierEffectiveTimestamp != null)) return unknown;
    multiplier = Number(s.newMultiplier != null && at >= s.newMultiplierEffectiveTimestamp ? s.newMultiplier : s.multiplier);
  }
  return { status: 'ok', multiplier };
}
export async function scaled_amount_check(http: DataClient, mint: string, time: string, program?: string) {
  if (program && program !== TOKEN_2022) return program === 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' ?
    { status: 'ok', multiplier: 1, evidence: [] } : { status: 'unknown', multiplier: null, evidence: [] };
  const data = await http.rpc(mint, 'getAccountInfo');
  const source = http.evidence?.get(`solana:getAccountInfo:jsonParsed:${mint}`);
  return { mint, time, ...mintMultiplier(data, seconds(time)), evidence: source ?
    [{ url: `https://solscan.io/token/${encodeURIComponent(mint)}`, fetched_at: source.fetched_at }] : [] };
}

// Confidence 0.9: own signed fill with an independently sourced historical counter price.
// Fixture-only stablecoin assumptions use 0.8. This is evidence strength, not a calibrated probability. Reject historical points over one hour away.
export async function counter_leg(http: DataClient, event: Event, coins: ListedCoin[], tx: any,
  scale: (mint: string, time: string, program?: string) => Promise<any>): Promise<Tier | null> {
  if (tx.status !== 'confirmed' || !tx.wallet_signed || !Number.isSafeInteger(tx.block_time)) return null;
  if (['lp_add', 'lp_remove', 'mint'].includes(tx.category)) return null;
  const changes = tx.wallet_token_changes ?? [], target = changes.find((b: any) => b.mint === event.mint);
  if (!target || changes.length !== 2) return null;
  const counter = changes.find((b: any) => b !== target);
  const tokenRaw = Number(target.amount), counterRaw = Number(counter.amount);
  if (!Number.isFinite(tokenRaw) || !Number.isFinite(counterRaw) || tokenRaw * counterRaw >= 0) return null;
  const id = counter.mint === NATIVE_SOL || counter.mint === WSOL ? 'solana' : counter.mint === USDC ? 'usd-coin' :
    counter.mint === USDT ? 'tether' : coins.find(c => c.platforms.solana === counter.mint)?.id;
  if (!id) return null;
  const time = new Date(tx.block_time * 1000).toISOString();
  const targetScale = await scale(event.mint, time, tx.token_programs?.[event.mint]);
  const counterScale = counter.mint === NATIVE_SOL || counter.mint === WSOL || counter.mint === USDC || counter.mint === USDT ?
    { status: 'ok', multiplier: 1, evidence: [] } : await scale(counter.mint, time, tx.token_programs?.[counter.mint]);
  if (targetScale.status !== 'ok' || counterScale.status !== 'ok') return null;
  const tokenAmount = Math.abs(tokenRaw) * targetScale.multiplier, counterAmount = Math.abs(counterRaw) * counterScale.multiplier;
  let usd: number, distance: number | null, pointTime: number | null = null, interpolation: any = null, assumed = false;
  const path = `/coins/${encodeURIComponent(id)}/market_chart/range`, params = { vs_currency: 'usd', from: tx.block_time - 3600, to: tx.block_time + 3600 };
  const evidence = [...(tx.evidence ?? []), ...targetScale.evidence, ...counterScale.evidence];
  if (http.fixtureMode && (id === 'usd-coin' || id === 'tether')) { usd = 1; distance = null; assumed = true; }
  else {
    let data: any;
    try { data = await http.cg(path, params); }
    catch (error) { if (error instanceof HttpError && error.status === 404) return null; throw error; }
    if (!Array.isArray(data?.prices)) throw new Error('Invalid counter price history');
    const points = data.prices.filter((p: any) => Array.isArray(p) && p.length >= 2 &&
      typeof p[0] === 'number' && Number.isFinite(p[0]) && typeof p[1] === 'number' && Number.isFinite(p[1]) && p[1] > 0 && Math.abs(p[0] / 1000 - tx.block_time) <= 3600)
      .sort((a: number[], b: number[]) => Math.abs(a[0] / 1000 - tx.block_time) - Math.abs(b[0] / 1000 - tx.block_time) || a[0] - b[0]);
    if (!points.length) return null;
    usd = points[0][1]; pointTime = points[0][0] / 1000; distance = Math.abs(pointTime - tx.block_time);
    const before = points.filter((p: number[]) => p[0] / 1000 <= tx.block_time).sort((a: number[], b: number[]) => b[0] - a[0])[0];
    const after = points.filter((p: number[]) => p[0] / 1000 >= tx.block_time).sort((a: number[], b: number[]) => a[0] - b[0])[0];
    if (before && after && before[0] < after[0]) {
      usd = before[1] + (after[1] - before[1]) * (tx.block_time * 1000 - before[0]) / (after[0] - before[0]);
      interpolation = { method: 'linear', points: [before, after].map(p => ({ time: p[0] / 1000, price_usd: p[1], offset_seconds: p[0] / 1000 - tx.block_time })) };
      pointTime = tx.block_time; distance = 0;
    }
    evidence.push(...responseEvidence(http, path, params));
  }
  const price = counterAmount * usd / tokenAmount;
  if (!(price > 0) || !Number.isFinite(price)) return null;
  return { tier: 'counter_leg', result_type: 'point', price_usd: price, confidence: assumed ? 0.8 : 0.9,
    context: targetScale.multiplier !== 1 ? ['scaled_amount'] : [], evidence,
    evidence_urls: evidence.map(e => e.url), reason: `Priced at $${price}: own transaction counter leg (${counterAmount} ${id} at $${usd}; ${interpolation ? `linear interpolation between offsets ${interpolation.points.map((p: any) => p.offset_seconds).join(' and ')} s from blockTime` : distance === null ? 'fixture stablecoin assumption' : `historical point ${distance} s from blockTime`})${assumed ? '; stablecoin_assumed_1usd (fixture only)' : ''}${targetScale.multiplier !== 1 ? `; scaled_amount multiplier ${targetScale.multiplier}, price per UI unit` : ''}.`,
    details: { counter_mint: counter.mint, counter_coin_id: id, counter_amount: counterAmount, token_amount: tokenAmount,
      counter_usd: usd, block_time: tx.block_time, point_time: pointTime, point_distance_seconds: distance,
      multiplier: targetScale.multiplier, ...(interpolation ? { interpolation } : {}), ...(assumed ? { stablecoin_assumed_1usd: true } : {}) } };
}
