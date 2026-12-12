import { tradePrice } from './events.ts';
import type { Event, ListedCoin, RecordRow, Cause } from './types.ts';

export const COVERAGE_START = '2026-05-01T00:00:00Z';
export const LAUNCH_WINDOW_MIN = 15;
export const SUSPECT_POOL_RATIO = 3;
export const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b), n = sorted.length;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
};
export function lookalikes(mint: string, symbol: string, coins: ListedCoin[]) {
  return coins.filter(c => c.platforms.solana && c.platforms.solana !== mint && c.symbol.toLowerCase() === symbol.toLowerCase());
}
// Returned candles are bounded samples, so this is the earliest *observed* coverage, not a claim about a pool's birth.
export function preCoverage(event: Event, candleTimes: number[] = []): boolean {
  const at = Date.parse(event.time) / 1000;
  return at < Date.parse(COVERAGE_START) / 1000 || (candleTimes.length > 0 && at < Math.min(...candleTimes));
}
export function launchAge(event: Event, pools: Array<{ created_at: string | null }>): number | null {
  const times = pools.map(p => Date.parse(p.created_at ?? '') / 1000).filter(Number.isFinite);
  if (!times.length) return null;
  const age = Date.parse(event.time) / 1000 - Math.min(...times);
  return age >= 0 && age < LAUNCH_WINDOW_MIN * 60 ? age : null;
}
export function missingPools(pools: Array<{ address: string }>, rows: RecordRow[]): string[] {
  const current = new Set(pools.map(p => p.address));
  return [...new Set<string>(rows.map(r => r.attributes.pool_address).filter(p => p && !current.has(p)))];
}
export function filterSuspect(rows: RecordRow[], mint: string) {
  const groups = new Map<string, RecordRow[]>();
  for (const row of rows) {
    const pool = row.attributes.pool_address;
    if (pool) groups.set(pool, [...(groups.get(pool) ?? []), row]);
  }
  const dropped: string[] = [];
  const allAnomalous = new Set([...groups].filter(([, group]) => group.every(r => r.attributes.is_anomalous)).map(([pool]) => pool));
  for (const [pool, group] of groups) {
    const prices = group.map(r => tradePrice(r, mint)?.price).filter((p): p is number => p != null);
    const others = rows.filter(r => r.attributes.pool_address !== pool && !allAnomalous.has(r.attributes.pool_address))
      .map(r => tradePrice(r, mint)?.price).filter((p): p is number => p != null);
    if (allAnomalous.has(pool) || (prices.length && others.length &&
      Math.max(median(prices) / median(others), median(others) / median(prices)) > SUSPECT_POOL_RATIO)) dropped.push(pool);
  }
  return { rows: rows.filter(r => !dropped.includes(r.attributes.pool_address)), dropped };
}
export function finalCause(pools: any[], observed: number, coveringCandle: boolean): Cause {
  return !pools.length && !observed && !coveringCandle ? 'no_market' : 'thin_evidence';
}
