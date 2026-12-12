import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { jsonl, key, save, validCall } from './common.ts';
import type { Prediction, Step } from './common.ts';

function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical);
  return value !== null && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
}
export function normalized(args: Record<string, any>) {
  const { reason, memo, ...values } = args;
  if (Array.isArray(values.mints)) values.mints = [...values.mints].sort();
  return JSON.stringify(canonical(values));
}
export function score(steps: Step[], predictions: Prediction[]) {
  const expected = new Map(steps.map(s => [key(s), s])), byKey = new Map<string, Prediction>();
  if (expected.size !== steps.length) throw new Error('Duplicate expected step');
  for (const p of predictions) {
    const k = key(p);
    if (!expected.has(k)) throw new Error(`Unknown prediction step: ${k}`);
    if (byKey.has(k)) throw new Error(`Duplicate prediction: ${k}`);
    if (!Number.isFinite(p.latency_ms) || p.latency_ms < 0) throw new Error(`Invalid latency: ${k}`);
    byKey.set(k, p);
  }
  function metrics(selected: Step[]) {
    let valid = 0, sameTool = 0, sameArgs = 0, finishCause = 0, finishOutcome = 0, finishes = 0, missing = 0;
    const latencies: number[] = [];
    for (const s of selected) {
      const p = byKey.get(key(s));
      if (!p) missing++; else latencies.push(p.latency_ms);
      const call = p && !p.error ? validCall(p.message, s.tools) : null;
      if (call && (!s.force_finish || call.name === 'finish')) {
        valid++;
        if (call.name === s.expected.name) {
          sameTool++;
          if (normalized(call.arguments) === normalized(s.expected.arguments)) sameArgs++;
        }
      }
      if (s.expected.name === 'finish' && 'proposed_outcome' in s.expected.arguments) {
        finishes++;
        if (call?.name === 'finish' && call.arguments.proposed_outcome?.cause === s.expected.arguments.proposed_outcome.cause) finishCause++;
        if (call?.name === 'finish' && JSON.stringify(canonical(call.arguments.proposed_outcome)) === JSON.stringify(canonical(s.expected.arguments.proposed_outcome))) finishOutcome++;
      }
    }
    latencies.sort((a, b) => a - b);
    const rate = (n: number, d = selected.length) => d ? n / d : null;
    return { steps: selected.length, predicted: selected.length - missing, missing, valid_call: rate(valid), same_tool: rate(sameTool),
      same_arguments: rate(sameArgs), finish_steps: finishes, finish_cause: rate(finishCause, finishes), finish_outcome: rate(finishOutcome, finishes),
      mean_latency_ms: latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length : null,
      p90_latency_ms: latencies.length ? latencies[Math.ceil(latencies.length * .9) - 1] : null };
  }
  return { overall: metrics(steps), by_kind: Object.fromEntries([...new Set(steps.map(s => s.kind))].sort().map(k => [k, metrics(steps.filter(s => s.kind === k))])) };
}
export function markdown(report: ReturnType<typeof score>) {
  const pct = (n: number | null) => n === null ? '—' : (n * 100).toFixed(1) + '%';
  const ms = (n: number | null) => n === null ? '—' : n.toFixed(1);
  return '| Kind | Steps | Missing | Valid call | Same tool | Same args | Finish cause | Finish outcome | Mean ms | p90 ms |\n' +
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n' +
    Object.entries({ overall: report.overall, ...report.by_kind }).map(([kind, m]) => `| ${kind} | ${m.steps} | ${m.missing} | ${pct(m.valid_call)} | ${pct(m.same_tool)} | ${pct(m.same_arguments)} | ${pct(m.finish_cause)} | ${pct(m.finish_outcome)} | ${ms(m.mean_latency_ms)} | ${ms(m.p90_latency_ms)} |`).join('\n') + '\n';
}
export async function main(args = process.argv.slice(2)) {
  const { values: v } = parseArgs({ args, options: { steps: { type: 'string' }, predictions: { type: 'string' }, out: { type: 'string' } } });
  if (!v.steps || !v.predictions || !v.out) throw new Error('Required: --steps --predictions --out <prefix>');
  const report = score(await jsonl<Step>(v.steps), await jsonl<Prediction>(v.predictions));
  await save(v.out + '.json', JSON.stringify(report, null, 2) + '\n'); await save(v.out + '.md', markdown(report));
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then(r => console.log(markdown(r))).catch(e => { console.error(e.message); process.exitCode = 1; });
