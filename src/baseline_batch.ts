// Naive baseline on a finished batch: the token hour close (naiveCandle) for every held-out row the batch evaluated,
// scored against the same market and own-fill truths as the batch's own estimates. The batch estimates are not rerun.
import { mkdir, readdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { baselineMarkdown, baselineSummary, naiveCandle } from './eval.ts';
import { HttpClient, redact } from './http.ts';
import type { DataClient } from './http.ts';
import { FixtureClient } from './fixtures.ts';
import { envNumber } from './cli.ts';

const error = (price: number | null, truth: number | null) => price !== null && truth !== null ? Math.abs(price / truth - 1) * 100 : null;

export async function batchBaseline(batchDirs: string[], http: DataClient) {
  const arms: Record<string, any[]> = { naive: [], agent: [] };
  for (const dir of batchDirs) for (const name of (await readdir(join(dir, 'wallets'))).sort()) {
    const wallet = JSON.parse(await readFile(join(dir, 'wallets', name), 'utf8'));
    for (const row of wallet.eval?.results ?? []) {
      const naive = await naiveCandle(http, row.event);
      const price = naive.result_type === 'point' ? naive.price_usd : null;
      // naiveCandle makes exactly one request per row; count it even when a cache or a repeat served it.
      arms.naive.push({ ...row, tier: naive, coingecko_calls: 1,
        market_error_percent: error(price, row.market), own_fill_error_percent: error(price, row.own_fill) });
      arms.agent.push({ ...row, coingecko_calls: 0 });
    }
  }
  const summary = (rows: any[]) => ({ ...baselineSummary(rows), non_launch: baselineSummary(rows.filter(r => r.cause_class !== 'launch_window')), per_cause: Object.fromEntries([...new Set<string>(rows.map(r => r.cause_class))].sort()
    .map(cause => [cause, baselineSummary(rows.filter(r => r.cause_class === cause))])) });
  const result = { batches: batchDirs, arms: { naive: summary(arms.naive), agent: summary(arms.agent) } };
  // Agent calls per row are in the batch summary, not per held-out row.
  for (const s of [result.arms.agent, result.arms.agent.non_launch, ...Object.values(result.arms.agent.per_cause)]) s.coingecko_calls_per_row = null;
  return { ...result, results: arms };
}

// A batch with two copies of each full trace can exceed V8's single-string limit.
// Stream the report and retain agent traces only on their own arm. The hour
// close never used them and duplicating them also breaks Node's JSON reader.
export async function writeBaseline(file: string, report: Awaited<ReturnType<typeof batchBaseline>>) {
  const { results, ...summary } = report;
  function* chunks() {
    yield redact(JSON.stringify(summary).slice(0, -1)) + ',"results":{';
    for (const [i, [arm, rows]] of Object.entries(results).entries()) {
      yield (i ? ',' : '') + JSON.stringify(arm) + ':[';
      for (const [j, row] of rows.entries()) {
        const output = arm === 'naive' ? { ...row, trace: undefined } : row;
        yield (j ? ',' : '') + redact(JSON.stringify(output));
      }
      yield ']';
    }
    yield '}}\n';
  }
  const tmp = file + '.' + process.pid + '.tmp';
  try {
    await writeFile(tmp, chunks(), { mode: 0o600 });
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: { batch: { type: 'string' }, out: { type: 'string' }, record: { type: 'string' }, fixtures: { type: 'string' } } });
  if (!values.batch || !values.out) throw new Error('Required: --batch <dir[,dir]> and --out');
  if (values.fixtures && values.record) throw new Error('Use either --fixtures or --record');
  const http = values.fixtures ? new FixtureClient(values.fixtures) : new HttpClient({ recordDir: values.record, callCap: envNumber('COINGECKO_CALL_CAP', 400) });
  const report = await batchBaseline(values.batch.split(','), http);
  const groups = Object.fromEntries(Object.entries(report.arms).flatMap(([arm, s]: [string, any]) =>
    [[arm, s], ...Object.entries(s.per_cause).map(([cause, c]) => [`${arm} / ${cause}`, c])]));
  await mkdir(values.out, { recursive: true });
  await writeBaseline(join(values.out, 'baseline.json'), report);
  await writeFile(join(values.out, 'baseline.md'), redact(baselineMarkdown(groups as any)) + '\n', { mode: 0o600 });
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(r => console.log(baselineMarkdown({ naive: r.arms.naive, agent: r.arms.agent } as any))).catch(e => {
    console.error(redact(e instanceof Error ? e.message : 'Baseline failed')); process.exitCode = 1;
  });
}
