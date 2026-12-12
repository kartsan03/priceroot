// Independent truth for a finished batch baseline: the wallet's own fill from its onchain balance changes (RPC
// getTransaction), the counter asset (SOL, USDC, USDT or a listed coin) priced from CoinGecko coin history at block time.
// It does not use CoinGecko's onchain token trades or prices. Scores both arms (naive hour close, agent) against it.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { percentile } from './eval.ts';
import { HttpClient, redact } from './http.ts';
import type { DataClient } from './http.ts';
import { FixtureClient } from './fixtures.ts';
import { envNumber } from './cli.ts';
import { createDataTools } from './tools/index.ts';
import type { Extraction } from './events.ts';

const counterFill = (http: DataClient) => {
  let extraction: Promise<Extraction> | undefined;
  return async (row: any) => {
    extraction ??= http.cg('/coins/list', { include_platform: 'true' }, 86_400_000)
      .then(coins => ({ events: [], trades: [], transfers: [], coins, complete: true, warnings: [], from: '', to: '' }));
    return createDataTools(http, row.wallet, row.event, await extraction, [], undefined, 0, 'v2').counter_leg();
  };
};
export async function counterTruth(baseline: any, http: DataClient, fill: (row: any) => Promise<any> = counterFill(http)) {
  const truths = new Map<string, { price_usd: number; evidence: string[] } | null>();
  for (const row of baseline.results.agent) {
    if (truths.has(row.event.id)) continue;
    let tier: any = null;
    try { tier = await fill(row); }
    catch { tier = null; }
    truths.set(row.event.id, tier?.result_type === 'point' && tier.price_usd > 0 ? { price_usd: tier.price_usd, evidence: tier.evidence_urls ?? [] } : null);
  }
  const stats = (rows: any[]) => {
    const errors = rows.filter(r => r.tier.result_type === 'point').flatMap(r => {
      const truth = truths.get(r.event.id);
      return truth ? [Math.abs(r.tier.price_usd / truth.price_usd - 1) * 100] : [];
    });
    const false_prices = errors.filter(v => v > 20).length;
    return { rows: rows.length, n: errors.length, p50: percentile(errors, 0.5), p90: percentile(errors, 0.9),
      false_prices, false_price_rate: errors.length ? false_prices / errors.length : null };
  };
  const groups = (rows: any[]) => ({ all: stats(rows), non_launch: stats(rows.filter(r => r.cause_class !== 'launch_window')),
    normal: stats(rows.filter(r => r.cause_class === 'normal')) });
  return { truth: 'own fill from onchain balance changes (RPC), counter asset priced by CoinGecko coin history at block time',
    rows: truths.size, rows_with_truth: [...truths.values()].filter(Boolean).length,
    arms: { naive: groups(baseline.results.naive), agent: groups(baseline.results.agent) },
    results: [...truths].map(([event_id, truth]) => ({ event_id, ...(truth ?? { price_usd: null, evidence: [] }) })) };
}

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: { baseline: { type: 'string' }, out: { type: 'string' }, record: { type: 'string' }, fixtures: { type: 'string' } } });
  if (!values.baseline || !values.out) throw new Error('Required: --baseline <baseline.json from baseline_batch.ts> and --out');
  if (values.fixtures && values.record) throw new Error('Use either --fixtures or --record');
  const http = values.fixtures ? new FixtureClient(values.fixtures) : new HttpClient({ recordDir: values.record, callCap: envNumber('COINGECKO_CALL_CAP', 400) });
  const report = await counterTruth(JSON.parse(await readFile(values.baseline, 'utf8')), http);
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, 'counter_truth.json'), redact(JSON.stringify(report, null, 2)) + '\n', { mode: 0o600 });
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(r => console.log(JSON.stringify({ rows: r.rows, rows_with_truth: r.rows_with_truth, arms: r.arms }, null, 1))).catch(e => {
    console.error(redact(e instanceof Error ? e.message : 'Counter truth failed')); process.exitCode = 1;
  });
}
