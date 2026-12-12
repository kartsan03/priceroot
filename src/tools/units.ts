import { median } from '../causes.ts';
import { tradePrice } from '../events.ts';
import type { RecordRow } from '../types.ts';

const within = (value: number, target: number, tolerance: number) => Math.abs(value / target - 1) <= tolerance + 1e-12;
// Classify a pool from its event trades where possible; current pool prices are fallback evidence only.
export function resolvePoolUnits(rows: RecordRow[], mint: string, multiplier: number, pools: any[], anchor: number | null, complete = true) {
  const groups = new Map<string, number[]>();
  for (const row of rows) {
    const price = tradePrice(row, mint)?.price, pool = row.attributes.pool_address;
    if (pool && price) groups.set(pool, [...(groups.get(pool) ?? []), price]);
  }
  for (const pool of pools) if (!groups.has(pool.address) && pool.price_usd > 0) groups.set(pool.address, [pool.price_usd]);
  const units = [...groups].map(([pool, prices]) => ({ pool, median_usd: median(prices), unit: 'unresolved', divisor: null as number | null }));
  if (Math.abs(multiplier - 1) <= 0.03) {
    // Raw and UI prices differ by at most 3% here; treat as per raw unit (CoinGecko's usual onchain unit).
    for (const entry of units) { entry.unit = 'indistinct'; entry.divisor = multiplier; }
  } else if (anchor !== null) {
    for (const entry of units) {
      const raw = within(entry.median_usd / anchor, multiplier, 0.15), ui = within(entry.median_usd / anchor, 1, 0.15);
      if (raw !== ui) { entry.unit = raw ? 'raw' : 'UI'; entry.divisor = raw ? multiplier : 1; }
    }
  } else if (complete) {
    // Tight clusters: every member must lie within 15% of the first member. Extra clusters make units ambiguous.
    const clusters: typeof units[] = [];
    for (const entry of [...units].sort((a, b) => a.median_usd - b.median_usd)) {
      const last = clusters.at(-1);
      if (last && within(entry.median_usd, last[0].median_usd, 0.15)) last.push(entry); else clusters.push([entry]);
    }
    if (clusters.length === 2 && within(median(clusters[1].map(p => p.median_usd)) / median(clusters[0].map(p => p.median_usd)), multiplier, 0.05)) {
      clusters.forEach((cluster, i) => cluster.forEach(entry => {
        const raw = i === 1; entry.unit = raw ? 'raw' : 'UI'; entry.divisor = raw ? multiplier : 1;
      }));
    }
  }
  const byPool = new Map(units.map(u => [u.pool, u]));
  const normalized = rows.flatMap(row => {
    const entry = byPool.get(row.attributes.pool_address), quote = tradePrice(row, mint);
    if (!entry?.divisor || !quote) return [];
    const key = row.attributes.to_token_address === mint ? 'price_to_in_usd' : 'price_from_in_usd';
    return [{ ...row, attributes: { ...row.attributes, [key]: quote.price / entry.divisor,
      reported_price_usd: quote.price, price_unit: 'UI', reported_price_unit: entry.unit } }];
  });
  // Report only pools with event trades; untraded pools from the pool list served as clustering context.
  const traded = new Set(rows.map(row => row.attributes.pool_address)), reported = units.filter(u => traded.has(u.pool));
  return { rows: normalized, pool_units: reported, unit_unresolved: reported.filter(u => !u.divisor).map(u => u.pool),
    scaled_unit_ambiguous: !normalized.length, multiplier, price_unit: 'UI' };
}
