import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { OpenAIModel, ModelFailure } from '../llm.ts';
import type { ModelClient } from '../llm.ts';
import { redact } from '../http.ts';
import { jsonl, optionalJsonl, key, limit } from './common.ts';
import type { Step, Prediction } from './common.ts';

export async function predict(steps: Step[], out: string, model: ModelClient, count = Infinity) {
  const previous = await optionalJsonl<Prediction>(out), done = new Set(previous.map(key));
  const known = new Set(steps.map(key));
  if (known.size !== steps.length || done.size !== previous.length || previous.some(p => !known.has(key(p)))) throw new Error('Mismatched or duplicate prediction ids');
  await mkdir(dirname(out), { recursive: true }); let written = 0;
  for (const s of steps) {
    if (done.has(key(s))) continue;
    if (written >= count) break;
    let prediction: Prediction;
    try {
      const reply = await model.complete({ event_id: key(s), messages: s.messages, tools: s.tools, forceFinish: s.force_finish });
      prediction = { id: s.id, step: s.step, message: reply.message, latency_ms: reply.latency_ms, cost_usd: reply.cost_usd };
    } catch (e) {
      // Stop without marking an unattempted, cap-blocked step complete. Resume with a new budget.
      if (!(e instanceof ModelFailure) || e.message === 'cost cap reached') throw e;
      prediction = { id: s.id, step: s.step, message: { role: 'assistant', content: null }, latency_ms: e.latency_ms, cost_usd: e.cost_usd, error: e.message };
    }
    await appendFile(out, redact(JSON.stringify(prediction)) + '\n', { mode: 0o600 }); written++;
  }
  return { written, skipped: done.size };
}
export async function main(args = process.argv.slice(2), deps: { model?: ModelClient } = {}) {
  const { values: v } = parseArgs({ args, options: { steps: { type: 'string' }, out: { type: 'string' }, limit: { type: 'string' } } });
  if (!v.steps || !v.out) throw new Error('Required: --steps --out [--limit N]');
  const count = limit(v.limit), steps = await jsonl<Step>(v.steps);
  return predict(steps, v.out, deps.model ?? new OpenAIModel(), count);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then(r => console.log(JSON.stringify(r))).catch(e => { console.error(redact(e.message)); process.exitCode = 1; });
