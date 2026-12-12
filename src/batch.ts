import { methodVersion } from './method.ts';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { envNumber } from './cli.ts';
import { extractEvents } from './events.ts';
import { evaluate, summarize, causeTable, markdownTable } from './eval.ts';
import { FixtureClient } from './fixtures.ts';
import { HttpClient, redact } from './http.ts';
import type { DataClient } from './http.ts';
import { run, validateOptions } from './run.ts';
import type { RunResult } from './run.ts';
import type { Investigation } from './types.ts';
import { ModelReplayError, plannerOptions } from './llm.ts';
import type { ModelClient } from './llm.ts';
import { combineComparisons, comparePlanners, comparisonClients, comparisonMarkdown } from './compare.ts';

type Universe = {
  name: string; window: { from: string; to: string }; wallets: Array<{ wallet: string }>;
  method: { repo_commit: string; events_per_wallet_cap: number; heldout_rows_per_wallet_cap: number };
  material_threshold_usd: number;
  kill_criterion: { heldout_market_p50_max_pct_non_launch: number; heldout_n_min: number;
    material_exceptions_min: number; priced_tier_1_2_share_min: number };
};
type WalletResult = {
  wallet: string; universe_sha256: string; method_commit: string;
  status: 'complete' | 'no_exceptions' | 'partial' | 'error';
  collection_scope: 'recorded_sample' | 'full' | 'unknown';
  extraction_complete: boolean; exceptions_discovered: number | null;
  http_retries?: number;
  run: RunResult | null; eval: Awaited<ReturnType<typeof evaluate>> | null;
  errors: Array<{ stage: string; message: string }>;
  planner?: 'fixed' | 'llm'; compare_planners?: boolean; llm_run?: RunResult;
  planner_comparison?: ReturnType<typeof comparePlanners>;
};
const tier12 = (r: Investigation) => r.tier.result_type === 'point' && ['exact_trade', 'counter_leg', 'nearest_trades'].includes(r.tier.tier);
function rowCounts(rows: Investigation[], threshold: number) {
  const material = rows.filter(r => r.indicative_usd != null && r.indicative_usd >= threshold);
  return { investigated: rows.length,
    by_tier: Object.fromEntries(['exact_trade', 'counter_leg', 'nearest_trades', 'candle_range', 'could_not_determine'].map(t => [t, rows.filter(r => r.tier.tier === t).length])),
    refusals_by_cause: Object.fromEntries([...new Set(rows.filter(r => r.tier.result_type === 'refusal').map(r => r.tier.cause ?? 'evidence_unavailable'))].sort()
      .map(c => [c, rows.filter(r => r.tier.result_type === 'refusal' && (r.tier.cause ?? 'evidence_unavailable') === c).length])),
    material_count: material.length, material_priced_tier_1_2: material.filter(tier12).length,
    material_indicative_usd: material.reduce((n, r) => n + r.indicative_usd!, 0) };
}
export function batchSummary(universe: Universe, sha256: string, wallets: WalletResult[], mode: string) {
  const rows = wallets.flatMap(w => w.run?.rows ?? []), heldout = wallets.flatMap(w => w.eval?.results ?? []);
  const counts = rowCounts(rows, universe.material_threshold_usd);
  const nonLaunch = summarize(heldout.filter(r => r.cause_class !== 'launch_window'));
  const share = counts.material_count ? counts.material_priced_tier_1_2 / counts.material_count : null;
  const criterion = universe.kill_criterion;
  // Use market-comparable non-launch point rows for the sample-size gate, conservatively.
  const checks = [
    { criterion: 'heldout_market_p50_max_pct_non_launch', actual: nonLaunch.market.p50, operator: '<=', threshold: criterion.heldout_market_p50_max_pct_non_launch },
    { criterion: 'heldout_n_min', actual: nonLaunch.market.n, operator: '>=', threshold: criterion.heldout_n_min },
    { criterion: 'material_exceptions_min', actual: counts.material_count, operator: '>=', threshold: criterion.material_exceptions_min },
    { criterion: 'priced_tier_1_2_share_min', actual: share, operator: '>=', threshold: criterion.priced_tier_1_2_share_min },
  ].map(c => ({ ...c, pass: c.actual !== null && (c.operator === '<=' ? c.actual <= c.threshold : c.actual >= c.threshold) }));
  return { name: universe.name, universe_sha256: sha256, method_commit: universe.method.repo_commit, mode,
    window: universe.window, material_threshold_usd: universe.material_threshold_usd,
    complete: wallets.every(w => ['complete', 'no_exceptions'].includes(w.status)),
    http_retries: wallets.reduce((n, w) => n + (w.http_retries ?? 0), 0),
    wallets: wallets.map(w => ({ wallet: w.wallet, status: w.status, collection_scope: w.collection_scope, extraction_complete: w.extraction_complete,
      http_retries: w.http_retries ?? 0,
      exceptions_discovered: w.exceptions_discovered, ...rowCounts(w.run?.rows ?? [], universe.material_threshold_usd),
      heldout_n: w.eval?.n ?? null, errors: w.errors })),
    exceptions_discovered: wallets.reduce((n, w) => n + (w.exceptions_discovered ?? 0), 0),
    wallets_with_unknown_discovery: wallets.filter(w => w.exceptions_discovered === null).length,
    ...counts, heldout: { overall: summarize(heldout), per_cause: causeTable(heldout), non_launch: nonLaunch },
    ...(wallets.some(w => w.compare_planners) ? {
      investigation_comparison: combineComparisons(wallets.flatMap(w => w.planner_comparison ? [w.planner_comparison] : [])),
      heldout_comparison: combineComparisons(wallets.flatMap(w => w.eval?.planner_comparison ? [w.eval.planner_comparison] : [])),
      planner_comparison: combineComparisons(wallets.flatMap(w => [w.planner_comparison, w.eval?.planner_comparison].filter(Boolean) as Array<ReturnType<typeof comparePlanners>>)),
    } : {}),
    kill_criterion: { sample_basis: 'market-comparable non-launch point rows', priced_share_basis: 'material investigated rows',
      checks, pass: wallets.every(w => ['complete', 'no_exceptions'].includes(w.status)) && checks.every(c => c.pass) } };
}
export function summaryMarkdown(s: ReturnType<typeof batchSummary>) {
  return [`# ${s.name}`, '', `Universe SHA256: ${s.universe_sha256}`, `Method commit (declared): ${s.method_commit}`,
    `Window: ${s.window.from} to ${s.window.to} (exclusive UTC). Mode: ${s.mode}.`, '',
    `Wallets: ${s.wallets.length}; complete: ${s.complete}. Exceptions discovered: ${s.exceptions_discovered}; investigated: ${s.investigated}; unknown discovery: ${s.wallets_with_unknown_discovery} wallets.`,
    `Material (indicative >= $${s.material_threshold_usd}): ${s.material_count}; priced at tier 1–2: ${s.material_priced_tier_1_2}; indicative USD sum: $${s.material_indicative_usd.toFixed(2)}.`,
    'Indicative values size evidence only; they are not accepted prices or Koinly rates.', '',
    '| Wallet | Status | Discovered | Investigated | Material | Tier 1–2 material | Indicative USD (material) |',
    '|---|---|---:|---:|---:|---:|---:|',
    ...s.wallets.map(w => `| ${w.wallet} | ${w.status} | ${w.exceptions_discovered ?? 'unknown'} | ${w.investigated} | ${w.material_count} | ${w.material_priced_tier_1_2} | ${w.material_indicative_usd.toFixed(2)} |`), '',
    `Investigated by tier: ${Object.entries(s.by_tier).map(([k, v]) => `${k}=${v}`).join(', ')}.`,
    `Refusals by cause: ${Object.entries(s.refusals_by_cause).map(([k, v]) => `${k}=${v}`).join(', ') || 'none'}.`, '',
    markdownTable({ overall: s.heldout.overall, ...s.heldout.per_cause }), '',
    ...(s.planner_comparison ? [comparisonMarkdown(s.planner_comparison), ''] : []),
    `Kill criterion: ${s.kill_criterion.pass ? 'PASS' : 'FAIL'}. Sample basis: ${s.kill_criterion.sample_basis}; priced share basis: ${s.kill_criterion.priced_share_basis}.`,
    ...s.kill_criterion.checks.map(c => `- ${c.pass ? 'PASS' : 'FAIL'} ${c.criterion}: ${c.actual ?? 'unavailable'} ${c.operator} ${c.threshold}`),
    ...s.wallets.flatMap(w => w.errors.map(e => `- ${w.wallet} ${e.stage}: ${e.message}`)), '',
    ...(s.wallets.some(w => w.collection_scope === 'recorded_sample') ? ['Fixture discovery uses the recorded collector scope (newest receipt per mint, at most 40 candidates); it is not a full live exception census.', ''] : [])].join('\n');
}
export async function main(args = process.argv.slice(2), deps: { client?: () => DataClient; model?: ModelClient;
  walletWritten?: (result: WalletResult) => void | Promise<void> } = {}) {
  const { values } = parseArgs({ args, options: { method: { type: 'string' }, universe: { type: 'string' }, out: { type: 'string' },
    record: { type: 'string' }, fixtures: { type: 'string' }, wallets: { type: 'string' }, planner: { type: 'string' }, 'compare-planners': { type: 'boolean' } } });
  if (!values.universe || !values.out) throw new Error('Required: --universe and --out');
  if (values.fixtures && values.record) throw new Error('Use either --fixtures or --record');
  const method = methodVersion(values.method);
  const planner = await plannerOptions(values['compare-planners'] ? 'llm' : values.planner, values.fixtures, values.record, deps.model);
  if (values.planner && !['fixed', 'llm'].includes(values.planner)) throw new Error('Use --planner fixed or llm');
  const selectedPlanner = values.planner === 'llm' ? 'llm' : 'fixed';
  const bytes = await readFile(values.universe), universe: Universe = JSON.parse(bytes.toString('utf8'));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const subset = values.wallets?.split(',');
  if (subset?.some(w => !universe.wallets.some(entry => entry.wallet === w))) throw new Error('Subset wallet is not in the universe');
  const wallets = universe.wallets.filter(w => !subset || subset.includes(w.wallet));
  if (!Number.isFinite(universe.material_threshold_usd) || universe.material_threshold_usd < 0) throw new Error('Invalid material threshold');
  for (const w of wallets) for (const cap of [universe.method.events_per_wallet_cap, universe.method.heldout_rows_per_wallet_cap]) {
    validateOptions({ wallet: w.wallet, ...universe.window, maxEvents: cap });
    if (!Number.isInteger(cap)) throw new Error('Invalid universe cap');
  }
  await mkdir(join(values.out, 'wallets'), { recursive: true });
  const results: WalletResult[] = [];
  for (const { wallet } of wallets) {
    const file = join(values.out, 'wallets', wallet + '.json');
    let saved: WalletResult | undefined;
    try { saved = JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (saved) {
      if (saved.wallet !== wallet || saved.universe_sha256 !== sha256 || saved.method_commit !== universe.method.repo_commit) throw new Error('Existing wallet output belongs to a different universe');
      if ((saved.run?.summary.method ?? 'v1') !== method) throw new Error('Existing wallet output uses a different method; use a new --out');
      if ((saved.planner ?? 'fixed') !== selectedPlanner || Boolean(saved.compare_planners) !== Boolean(values['compare-planners'])) throw new Error('Existing wallet output uses different planner options; use a new --out');
      results.push(saved); continue;
    }
    const result: WalletResult = { wallet, universe_sha256: sha256, method_commit: universe.method.repo_commit,
      status: 'error', collection_scope: 'unknown', extraction_complete: false, exceptions_discovered: null, run: null, eval: null, errors: [],
      planner: selectedPlanner, compare_planners: Boolean(values['compare-planners']), http_retries: 0 };
    let stage = 'extraction';
    let http: DataClient | undefined;
    try {
      http = deps.client?.() ?? (values.fixtures ? new FixtureClient(values.fixtures) :
        new HttpClient({ recordDir: values.record, callCap: envNumber('COINGECKO_CALL_CAP', 400) }));
      const extraction = await extractEvents(http, wallet, universe.window.from, universe.window.to);
      result.collection_scope = http.fixtureMode ? 'recorded_sample' : 'full';
      result.exceptions_discovered = extraction.events.length;
      result.extraction_complete = extraction.complete;
      stage = 'run';
      try {
        const options = { wallet, method, ...universe.window, maxEvents: universe.method.events_per_wallet_cap };
        if (values['compare-planners']) {
          const [fixedHttp, llmHttp] = comparisonClients(http);
          const fixed = await run(options, { http: fixedHttp, extraction });
          const llm = await run(options, { ...planner, http: llmHttp, extraction });
          result.run = selectedPlanner === 'llm' ? llm : fixed;
          if (selectedPlanner !== 'llm') result.llm_run = llm;
          result.planner_comparison = comparePlanners(fixed.rows, llm.rows);
        } else result.run = await run(options, { ...planner, http, extraction });
      }
      catch (error) { if (error instanceof ModelReplayError) throw error; result.errors.push({ stage, message: redact(error instanceof Error ? error.message : 'Run failed') }); }
      stage = 'eval';
      result.eval = await evaluate(extraction, http, wallet, universe.method.heldout_rows_per_wallet_cap,
        { ...planner, method, planner: selectedPlanner, comparePlanners: values['compare-planners'] });
    } catch (error) { if (error instanceof ModelReplayError) throw error; result.errors.push({ stage, message: redact(error instanceof Error ? error.message : 'Wallet failed') }); }
    result.http_retries = http?.retries ?? 0;
    if (result.run) {
      const capped = Math.min(result.exceptions_discovered!, universe.method.events_per_wallet_cap);
      result.status = result.errors.length || !result.extraction_complete || result.run.rows.length < capped ? 'partial' :
        result.exceptions_discovered === 0 ? 'no_exceptions' : 'complete';
    }
    await writeFile(file, redact(JSON.stringify(result, null, 2)) + '\n', { mode: 0o600 });
    await deps.walletWritten?.(result);
    results.push(result);
  }
  const summary = batchSummary(universe, sha256, results, values.fixtures ? 'fixtures' : 'live');
  await writeFile(join(values.out, 'summary.json'), redact(JSON.stringify(summary, null, 2)) + '\n', { mode: 0o600 });
  const markdown = redact(summaryMarkdown(summary));
  await writeFile(join(values.out, 'summary.md'), markdown, { mode: 0o600 });
  return summary;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(s => console.log(summaryMarkdown(s))).catch(error => {
    console.error(redact(error instanceof Error ? error.message : 'Batch failed')); process.exitCode = 1;
  });
}
