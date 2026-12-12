import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { envNumber } from './cli.ts';
import { comparisonClients } from './compare.ts';
import { naiveCandle } from './eval.ts';
import { csv, errors, errorStats, priceError, readRows, rowColumns } from './evalpack.ts';
import type { PackRow } from './evalpack.ts';
import { FixtureClient } from './fixtures.ts';
import { HttpClient, redact } from './http.ts';
import type { DataClient } from './http.ts';
import { beforeOnly } from './live_eval.ts';
import { ModelFailure, plannerOptions, recordModels, ReplayModel } from './llm.ts';
import type { ModelClient } from './llm.ts';
import { investigate } from './loop.ts';
import type { ModelInvestigation } from './loop.ts';
import { rowEvent } from './score_runner.ts';
import { createDataTools } from './tools/index.ts';
import type { Tier, Trace } from './types.ts';

const json = async (file: string) => JSON.parse(await readFile(file, 'utf8'));
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const resultColumns = ['row_id', 'arm', 'status', 'refusal_cause', 'price_usd', 'market_truth_usd', 'error_pct',
  'coingecko_calls', 'model_cost_usd', 'latency_ms', 'validator_added_checks', 'model_agreed', 'memo_replaced', 'model_fallback'];
const allArms = ['fixed', 'model', 'hourly'] as const;
type Arm = typeof allArms[number];
type Status = 'priced' | 'range' | 'refusal' | 'error' | 'not_run';
type Result = { row_id: string; arm: Arm; status: Status; refusal_cause: string | null; price_usd: number | null;
  market_truth_usd: number | null; error_pct: number | null; coingecko_calls: number; model_cost_usd?: number;
  latency_ms?: number; validator_added_checks?: number; model_agreed?: boolean; memo_replaced?: boolean; model_fallback?: string };

async function select(dirs: string[], ruleFile: string) {
  const rule = await json(ruleFile);
  if (!Array.isArray(rule?.exclude_cause_classes) || rule.exclude_cause_classes.some(c => typeof c !== 'string') ||
      typeof rule.require_market_truth !== 'boolean' || !Number.isSafeInteger(rule.max_per_mint) ||
      rule.max_per_mint < 1 || rule.order !== 'event_time') throw new Error('Invalid holdout selection rule');
  const rows: PackRow[] = [];
  for (const dir of dirs) {
    const summary = await json(join(dir, 'summary.json'));
    for (const { wallet } of summary.wallets) {
      const saved = await json(join(dir, 'wallets', wallet + '.json'));
      for (const r of saved.eval?.results ?? []) {
        const truth = positive(r.market) ? r.market : null;
        if (rule.exclude_cause_classes.includes(r.cause_class) || (rule.require_market_truth && truth === null)) continue;
        const e = r.event, t = r.tier;
        if (!Number.isFinite(Date.parse(e.time))) throw new Error('Invalid held-out event time');
        const source = (r.market_evidence ?? []).map(({ url }) => {
          const u = new URL(url);
          for (const k of [...u.searchParams.keys()]) if (/key|token|auth/i.test(k)) u.searchParams.delete(k);
          return u.pathname.replace(/^\/api\/v3/, '') + u.search;
        }).join(' | ');
        const row = { run: basename(resolve(dir)), universe: summary.universe_sha256, wallet, mint: e.mint, event_id: e.id,
          tx_hash: e.tx_hash, event_time: e.time, kind: e.kind, amount: e.amount, counterparty: e.counterparty ?? '',
          cause_class: r.cause_class, agent_tier: t.tier, agent_result_type: t.result_type, agent_price_usd: t.price_usd,
          agent_low_usd: t.band?.[0], agent_high_usd: t.band?.[1], refusal_cause: t.cause, naive_price_usd: null,
          market_truth_usd: truth, market_trade_count: r.market_trade_count, market_truth_source: source,
          own_fill_usd: r.own_fill ?? null, onchain_fill_usd: null, agent_before_only_price_usd: null,
          excluded_reason: r.cause_class === 'launch_window' ? 'launch_second' : truth === null ? 'no_market_truth' : 'none' };
        rows.push({ ...row, ...errors(row) });
      }
    }
  }
  rows.sort((a, b) => Date.parse(a.event_time) - Date.parse(b.event_time) ||
    (a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0));
  const perMint = new Map<string, number>();
  return rows.filter(r => {
    const count = (perMint.get(r.mint) ?? 0) + 1;
    perMint.set(r.mint, count);
    return count <= rule.max_per_mint;
  });
}

function decision(result: Result, tier: Pick<Tier, 'result_type' | 'price_usd' | 'cause'>) {
  if (tier.result_type === 'point') {
    if (!positive(tier.price_usd)) return;
    result.status = 'priced';
    result.price_usd = tier.price_usd;
    result.error_pct = priceError(tier.price_usd, result.market_truth_usd);
  } else {
    result.status = tier.result_type;
    if (tier.result_type === 'refusal') result.refusal_cause = tier.cause ?? 'evidence_unavailable';
  }
}

async function runRows(rows: PackRow[], arms: Arm[], source: DataClient, fixtures?: string, record?: string, injectedModel?: ModelClient) {
  // Both planners share a frozen response per request, and the request count includes cache hits.
  const [http] = comparisonClients(source);
  const cap = arms.includes('model') ? envNumber('COST_CAP_USD', 0.10) : 0;
  let model: ModelClient | undefined, modelStop: 'cost_cap' | 'model_failure' | null = null, spent = 0;
  if (rows.length && arms.includes('model')) {
    if (cap === 0) modelStop = 'cost_cap';
    else {
      try { model = (await plannerOptions('llm', fixtures, record, injectedModel)).model; }
      catch { modelStop = 'model_failure'; }
    }
  }
  const results: Result[] = [], models: Array<{ model: ModelInvestigation }> = [], occurrence = new Map<string, number>();
  const matched = new Set<string>();
  for (const row of rows) {
    const count = (occurrence.get(row.event_id) ?? 0) + 1;
    occurrence.set(row.event_id, count);
    const row_id = count === 1 ? row.event_id : `${row.event_id}#${count}`;
    const event = rowEvent(row), group: Result[] = [];
    for (const arm of arms) {
      const result: Result = { row_id, arm, status: 'error', refusal_cause: null, price_usd: null,
        market_truth_usd: row.market_truth_usd, error_pct: null, coingecko_calls: 0 };
      group.push(result);
      const calls = http.calls;
      try {
        if (arm === 'fixed') {
          const [fixed] = await beforeOnly(row, http);
          decision(result, { ...fixed, cause: fixed.refusal_cause });
        } else if (arm === 'hourly') {
          decision(result, await naiveCandle(http, event, true));
        } else {
          result.model_cost_usd = 0;
          result.latency_ms = 0;
          if (modelStop || spent >= cap) {
            modelStop ??= 'cost_cap';
            result.status = 'not_run';
            continue;
          }
          const coins = await http.cg('/coins/list', { include_platform: 'true' }, 86_400_000);
          const trace: Trace[] = [];
          const extraction = { events: [], trades: [], transfers: [], coins, complete: true, warnings: [], from: event.time, to: event.time };
          const tools = createDataTools(http, row.wallet, event, extraction, trace, event.tx_hash, 2, 'v2', true);
          const charge = (cost: number, latency: number) => {
            if (Number.isFinite(cost) && cost >= 0) { spent += cost; result.model_cost_usd! += cost; }
            if (Number.isFinite(latency) && latency >= 0) result.latency_ms! += latency;
          };
          const overReplayCap = (cost: number) => model instanceof ReplayModel && spent + cost > cap;
          const metered: ModelClient = { complete: async request => {
            try {
              if (spent >= cap) throw new ModelFailure('cost cap reached');
              const reply = await model!.complete(request);
              if (overReplayCap(reply.cost_usd)) throw new ModelFailure('cost cap reached');
              charge(reply.cost_usd, reply.latency_ms);
              return reply;
            } catch (error) {
              if (error instanceof ModelFailure && (error.message === 'cost cap reached' || overReplayCap(error.cost_usd))) {
                modelStop = 'cost_cap';
                throw new ModelFailure('cost cap reached');
              }
              // One failed model call: investigate falls back to the rules for this row; the arm continues.
              if (error instanceof ModelFailure) charge(error.cost_usd, error.latency_ms);
              throw error;
            }
          } };
          const evaluated = await investigate(event, [], tools, trace, metered,
            { event_id: `holdout:${row.wallet}:${row_id}`, skipExact: true, skipCounter: true });
          models.push(evaluated);
          result.validator_added_checks = evaluated.model.validator_added_checks.length;
          result.model_agreed = evaluated.model.agreement;
          result.memo_replaced = evaluated.model.memo_replaced;
          // The arm reports what the system returns: with a model failure that is the rules' fallback, marked per row.
          result.model_fallback = evaluated.model.fallback ?? '';
          decision(result, evaluated.tier);
        }
      } catch {
        // Evidence or model errors keep their row and any request or cost already incurred.
      } finally {
        if (arm === 'model' && modelStop === 'cost_cap') result.status = 'not_run';
        result.coingecko_calls = http.calls - calls;
      }
    }
    if (arms.length === allArms.length && group.every(r => r.status === 'priced')) matched.add(row_id);
    results.push(...group);
  }
  if (models.length) await recordModels(record, models);
  const stats = (group: Result[]) => {
    const { n, median, p90, max, share_gt_20 } = errorStats(group.flatMap(r => r.error_pct === null ? [] : [r.error_pct]));
    return { n, median, p90, max, share_gt_20 };
  };
  const sumCalls = (group: Result[]) => group.reduce((sum, r) => sum + r.coingecko_calls, 0);
  const byArm = Object.fromEntries(arms.map(arm => {
    const group = results.filter(r => r.arm === arm), n = group.length, priced = group.filter(r => r.status === 'priced').length;
    const refusals = group.filter(r => r.status === 'refusal'), causes = new Map<string, number>();
    for (const r of refusals) causes.set(r.refusal_cause!, (causes.get(r.refusal_cause!) ?? 0) + 1);
    return [arm, { n, priced, range: group.filter(r => r.status === 'range').length, refusals: refusals.length,
      refusals_by_cause: Object.fromEntries(causes), error: group.filter(r => r.status === 'error').length,
      not_run: group.filter(r => r.status === 'not_run').length, coverage: n ? priced / n : null, coverage_n: n,
      ...(arm === 'model' ? { model_fallbacks: group.filter(r => r.model_fallback).length } : {}),
      own_priced: stats(group), matched: arms.length === allArms.length ? stats(group.filter(r => matched.has(r.row_id))) : null }];
  }));
  const summary = { n: rows.length, all_three_priced_n: arms.length === allArms.length ? matched.size : null, arms: byArm,
    totals: { model_cost_usd: spent, coingecko_calls: Object.fromEntries(arms.map(arm => [arm, sumCalls(results.filter(r => r.arm === arm))])) },
    coingecko_call_basis: 'CoinGecko requests including cache hits', ...(modelStop ? { model_stop_reason: modelStop } : {}) };
  return { results, summary };
}

export async function main(args = process.argv.slice(2), deps: { client?: DataClient; model?: ModelClient } = {}) {
  const { values: v, positionals } = parseArgs({ args, allowPositionals: true, options: {
    select: { type: 'string', multiple: true }, rule: { type: 'string' }, out: { type: 'string' },
    rows: { type: 'string' }, fixtures: { type: 'string' }, record: { type: 'string' }, arms: { type: 'string' },
  } });
  if (v.select && v.rule && v.out && !v.rows && !v.fixtures && !v.record && !v.arms) {
    const rows = await select([...v.select, ...positionals], v.rule);
    await mkdir(dirname(v.out), { recursive: true });
    await writeFile(v.out, redact(csv(rows, rowColumns)), { mode: 0o600 });
    return;
  }
  if (!v.rows || !v.out || v.select || v.rule || positionals.length || (v.fixtures && v.record))
    throw new Error('Use --select <batch dir>... --rule <rule.json> --out <rows.csv> or --rows <rows.csv> --out <dir> [--fixtures <dir> | --record <dir>]');
  const arms = (v.arms?.split(',') ?? [...allArms]) as Arm[];
  if (new Set(arms).size !== arms.length || arms.some(a => !allArms.includes(a))) throw new Error('Use --arms fixed,model,hourly or a subset');
  const rows = await readRows(v.rows, true);
  const http = deps.client ?? (v.fixtures && rows.length ? new FixtureClient(v.fixtures) :
    new HttpClient({ recordDir: v.record, callCap: envNumber('COINGECKO_CALL_CAP', 400) }));
  const { results, summary } = await runRows(rows, arms, http, v.fixtures, v.record, deps.model);
  await mkdir(v.out, { recursive: true });
  const output = results.map(r => r.arm === 'model' ? r : { ...r, coingecko_calls: null });
  await writeFile(join(v.out, 'rows_result.csv'), redact(csv(output, resultColumns)), { mode: 0o600 });
  await writeFile(join(v.out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 });
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(error => { console.error(redact(error instanceof Error ? error.message : 'Holdout failed')); process.exitCode = 1; });
