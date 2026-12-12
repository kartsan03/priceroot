import { outcome } from './loop.ts';
import type { ModelInvestigation } from './loop.ts';
import type { Decision, Event, Tier } from './types.ts';
import { fixtureKey } from './http.ts';
import type { DataClient, Query } from './http.ts';

type Row = { event: Event; tier: Tier; decision?: Decision; coingecko_calls?: number; model?: ModelInvestigation };
function signature(row: Row) {
  return JSON.stringify({ ...outcome(row.tier), context: row.tier.context, confidence: row.tier.confidence,
    category: row.decision?.category, escalate: row.decision?.escalate });
}
function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b), position = (sorted.length - 1) * 0.9;
  return { mean: values.length ? values.reduce((n, v) => n + v, 0) / values.length : null,
    p90: values.length ? sorted[Math.floor(position)] + (sorted[Math.ceil(position)] - sorted[Math.floor(position)]) * (position % 1) : null,
    total: values.reduce((n, v) => n + v, 0) };
}
function metrics(rows: Row[]) {
  const sum = (key: 'prompt_tokens' | 'completion_tokens' | 'cost_usd') => rows.reduce((n, r) => n + (r.model?.[key] ?? 0), 0);
  const prompt = sum('prompt_tokens'), completion = sum('completion_tokens'), cost = sum('cost_usd');
  const agreements = rows.filter(r => r.model?.agreement).length, proposals = rows.filter(r => r.model?.proposed_outcome != null).length;
  return { events: rows.length, coingecko_calls: stats(rows.map(r => r.coingecko_calls ?? 0)),
    validator_added_checks: stats(rows.map(r => r.model?.validator_added_checks.length ?? 0)),
    memo_replacements: rows.filter(r => r.model?.memo_replaced).length,
    proposed_outcomes: proposals, agreements, agreement_rate: proposals ? agreements / proposals : null,
    prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, cost_usd: cost,
    tokens_per_event: rows.length ? (prompt + completion) / rows.length : null, cost_per_event_usd: rows.length ? cost / rows.length : null };
}
export function comparePlanners(fixed: Row[], llm: Row[]) {
  const byId = new Map(llm.map(r => [r.event.id, r]));
  const per_event = fixed.map(row => {
    const other = byId.get(row.event.id); byId.delete(row.event.id);
    return { event_id: row.event.id, decision_difference: !other || signature(row) !== signature(other),
      fixed_coingecko_calls: row.coingecko_calls ?? 0, llm_coingecko_calls: other?.coingecko_calls ?? null,
      agreement: other?.model?.agreement ?? false, proposed: other?.model?.proposed_outcome != null, validator_added_checks: other?.model?.validator_added_checks.length ?? 0,
      memo_replaced: other?.model?.memo_replaced ?? false, prompt_tokens: other?.model?.prompt_tokens ?? 0,
      completion_tokens: other?.model?.completion_tokens ?? 0, cost_usd: other?.model?.cost_usd ?? 0 };
  });
  return { rows: fixed.length, decision_differences: per_event.filter(r => r.decision_difference).length + byId.size,
    call_basis: 'CoinGecko tool requests including response-cache hits; extraction and held-out truth excluded',
    fixed: metrics(fixed), llm: metrics(llm), per_event };
}
export function combineComparisons(reports: Array<ReturnType<typeof comparePlanners>>) {
  const per_event = reports.flatMap(r => r.per_event);
  function side(name: 'fixed' | 'llm') {
    const sums = reports.reduce((s, r) => ({ events: s.events + r[name].events, agreements: s.agreements + r[name].agreements,
      proposed_outcomes: s.proposed_outcomes + r[name].proposed_outcomes, memo_replacements: s.memo_replacements + r[name].memo_replacements,
      prompt_tokens: s.prompt_tokens + r[name].prompt_tokens, completion_tokens: s.completion_tokens + r[name].completion_tokens,
      cost_usd: s.cost_usd + r[name].cost_usd }), { events: 0, agreements: 0, proposed_outcomes: 0, memo_replacements: 0, prompt_tokens: 0, completion_tokens: 0, cost_usd: 0 });
    const total = sums.prompt_tokens + sums.completion_tokens;
    return { ...sums, agreement_rate: sums.proposed_outcomes ? sums.agreements / sums.proposed_outcomes : null,
      coingecko_calls: stats(per_event.map(r => name === 'fixed' ? r.fixed_coingecko_calls : r.llm_coingecko_calls ?? 0)),
      validator_added_checks: stats(per_event.map(r => name === 'fixed' ? 0 : r.validator_added_checks)),
      total_tokens: total, tokens_per_event: sums.events ? total / sums.events : null, cost_per_event_usd: sums.events ? sums.cost_usd / sums.events : null };
  }
  return { rows: reports.reduce((n, r) => n + r.rows, 0), decision_differences: reports.reduce((n, r) => n + r.decision_differences, 0),
    call_basis: reports[0]?.call_basis ?? '', fixed: side('fixed'), llm: side('llm'), per_event };
}
// Freeze responses across both planners: live comparisons must see the same evidence too.
export function comparisonClients(source: DataClient): [DataClient, DataClient] {
  const responses = new Map<string, Promise<any>>();
  function once(key: string, fetch: () => Promise<any>) {
    if (!responses.has(key)) responses.set(key, fetch());
    return responses.get(key)!.then(value => structuredClone(value));
  }
  const view = (): DataClient => ({ calls: 0, fixtureMode: source.fixtureMode, evidence: source.evidence,
    async cg(path: string, params: Query = {}, ttl?: number) { this.calls++; return once(fixtureKey(path, params), () => source.cg(path, params, ttl)); },
    rpc(signature: string, method = 'getTransaction') { return once(`rpc ${method} ${signature}`, () => source.rpc(signature, method)); } });
  return [view(), view()];
}
export function comparisonMarkdown(report: ReturnType<typeof comparePlanners>) {
  const num = (n: number | null) => n === null ? '—' : Number(n.toFixed(6));
  return [`Decision differences: ${report.decision_differences} / ${report.rows}.`, `Call basis: ${report.call_basis}.`, '',
    '| Planner | Events | Agreement | CG mean | CG p90 | Added mean | Added total | Memo replaced | Tokens/event | Tokens total | USD/event | USD total |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...(['fixed', 'llm'] as const).map(name => {
      const m = report[name];
      return `| ${name} | ${m.events} | ${num(m.agreement_rate)} | ${num(m.coingecko_calls.mean)} | ${num(m.coingecko_calls.p90)} | ${num(m.validator_added_checks.mean)} | ${m.validator_added_checks.total} | ${m.memo_replacements} | ${num(m.tokens_per_event)} | ${m.total_tokens} | ${num(m.cost_per_event_usd)} | ${num(m.cost_usd)} |`;
    })].join('\n');
}
