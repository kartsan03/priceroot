import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { compactResult, outcome, SYSTEM_PROMPT, V2_SYSTEM_PROMPT } from './loop.ts';
import { redact } from './http.ts';
import type { Message } from './llm.ts';

export function teacherTrace(row: any, wallet: string | null, prompt = V2_SYSTEM_PROMPT) {
  const event = row.event, input = row.input_text ?? row.input;
  const recorded = row.model?.messages ?? (row.input && row.messages?.length ? row.messages : null) ?? (row.model?.exchanges?.length ? [
    { role: 'system', content: prompt }, ...row.model.exchanges.flatMap((e: any) => e.messages),
    ...(row.model.exchanges.at(-1)?.reply?.message ? [row.model.exchanges.at(-1).reply.message] : []),
  ] : null);
  const messages: Message[] = recorded ? structuredClone(recorded) : [
    { role: 'system', content: prompt }, { role: 'user', content: input ?? JSON.stringify({ ...event, known: { exact_trade: row.tier.tier === 'exact_trade' ? outcome(row.tier) : null } }) },
  ];
  const input_messages = row.input_messages?.length ? structuredClone(row.input_messages) : [];
  const summary = (step: any) => {
    const result = compactResult(step.result ?? {});
    if (prompt === SYSTEM_PROMPT || !['trades_near', 'price_at'].includes(step.tool)) return result;
    const scale = (row.trace ?? []).find((t: any) => t.tool === 'scaled_amount_check' &&
      t.input.mint === step.input.mint && t.input.time === step.input.time)?.result;
    if (scale?.status !== 'ok') return { status: 'scaled_amount_unknown', evidence: result.evidence ?? [] };
    // Tool evidence in v2 is already per UI unit; mixed token candles are skipped.
    return { ...result, multiplier: scale.multiplier, price_unit: 'UI' };
  };
  if (!recorded) {
    for (const [i, step] of (row.trace ?? []).filter((t: any) => !['planner', 'scaled_price_anchor', 'quote_candles'].includes(t.tool)).entries()) {
      const id = `fixed_${i}`;
      const name = ({ tx_details: 'classify_transaction', token_profile: 'check_coverage_and_index', price_at: 'fetch_candles', trades_near: 'fetch_trades' } as Record<string, string>)[step.tool] ?? step.tool;
      const args = step.tool === 'trades_near' ? { window_seconds: step.input.half ?? 60 } :
        ['parse_input', 'resolve_ticker', 'inactive_coin_lookup'].includes(step.tool) ? step.input :
        step.tool === 'check_quote' ? { price_usd: step.input.price_usd ?? step.input.price } : {};
      messages.push({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name,
        arguments: JSON.stringify({ ...args, reason: 'Execute the deterministic evidence check.' }) } }] });
      messages.push({ role: 'tool', tool_call_id: id, content: redact(JSON.stringify(summary(step))) });
    }
    messages.push({ role: 'assistant', content: null, tool_calls: [{ id: 'fixed_finish', type: 'function', function: {
      name: 'finish', arguments: JSON.stringify({ reason: 'Return the verified result.', proposed_outcome: outcome(row.tier), memo: row.tier.reason }) } }] });
  }
  // Failed or malformed model runs still end with the deterministic finish used as the teacher target.
  const last = messages.at(-1)?.tool_calls?.[0];
  let proposed: any;
  try { proposed = last?.function.name === 'finish' ? JSON.parse(last.function.arguments).proposed_outcome : null; } catch { /* malformed model arguments are evidence too */ }
  if (recorded && !proposed) messages.push({ role: 'assistant', content: null,
    tool_calls: [{ id: 'verifier_finish', type: 'function', function: { name: 'finish', arguments: JSON.stringify({
      reason: 'Deterministic fallback after incomplete model run.', proposed_outcome: outcome(row.tier), memo: row.tier.reason }) } }] });
  return { schema: 'price-forensics-teacher-v1', planner: recorded ? 'llm' : 'fixed',
    mint: event?.mint ?? row.mint ?? null, wallet: wallet || row.wallet || null, event_id: event?.id ?? null,
    messages: input_messages.length ? [...input_messages, ...messages] : messages, verifier_added_checks: row.model?.validator_added_checks ?? [],
    memo_guard: row.model?.memo_guard ?? { replaced: row.model?.memo_replaced ?? false, memo: row.memo ?? row.tier.reason, reason: row.model ? undefined : 'deterministic template' },
    final_result: { event, tier: row.tier, decision: row.decision },
    verifier_results: (row.trace ?? []).filter((t: any) => t.tool !== 'planner').map((t: any) => ({ tool: t.tool, input: t.input, result: summary(t) })) };
}
export async function exportTraces(dirs: string[], out: string) {
  const records: any[] = [], seen = new Set<string>();
  async function visit(file: string) {
    if (resolve(file) === resolve(out)) return;
    let value: any; try { value = JSON.parse(await readFile(file, 'utf8')); } catch (error) {
      if (error instanceof SyntaxError) throw new Error(`Invalid run JSON: ${file}`); throw error;
    }
    const add = (rows: any[], wallet?: string, prompt?: string) => {
      for (const row of rows) if (row.tier && (row.event || row.input)) {
        const owner = wallet ?? row.wallet ?? null, key = JSON.stringify([owner, row.event?.id, row.input_text ?? row.input, row.model?.event_id, row.tier]);
        if (seen.has(key)) continue; seen.add(key); records.push(teacherTrace(row, owner, prompt));
      }
    };
    if (Array.isArray(value)) {
      let summary: any = {};
      try { summary = JSON.parse(await readFile(join(dirname(file), 'summary.json'), 'utf8')); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      add(value, summary.wallet, summary.model_system_prompt ?? (summary.method === 'v1' ? SYSTEM_PROMPT : V2_SYSTEM_PROMPT));
    }
    else if (value?.run || value?.eval) {
      if (value.run) add(value.run.rows ?? [], value.wallet, value.run.summary?.model_system_prompt ?? (value.run.summary?.method === 'v1' ? SYSTEM_PROMPT : V2_SYSTEM_PROMPT));
      if (value.eval) add(value.eval.results ?? [], value.wallet, value.eval.model_system_prompt);
      if (value.llm_run) add(value.llm_run.rows ?? [], value.wallet, value.llm_run.summary?.model_system_prompt);
    } else if (value?.rows) add(value.rows, value.wallet ?? value.summary?.wallet, value.summary?.model_system_prompt);
    else if (value?.results) add(value.results, value.wallet, value.model_system_prompt);
    else if (Array.isArray(value?.wallets)) for (const w of value.wallets) if (w.results) add(w.results, w.wallet, w.model_system_prompt);
    if (value?.input && value?.tier && !value.rows?.length) add([value]);
  }
  async function walk(dir: string) {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = join(dir, item.name);
      if (item.isDirectory()) await walk(file);
      else if (item.isFile() && item.name.endsWith('.json')) await visit(file);
    }
  }
  for (const dir of dirs) await walk(dir);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, records.map(r => redact(JSON.stringify(r))).join('\n') + (records.length ? '\n' : ''), { mode: 0o600 });
  return { investigations: records.length, out };
}
export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: { runs: { type: 'string' }, out: { type: 'string' } } });
  if (!values.runs || !values.out) throw new Error('Required: --runs <dir>[,<dir>] --out traces.jsonl');
  return exportTraces(values.runs.split(','), values.out);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then(r => console.log(JSON.stringify(r))).catch(error => {
  console.error(redact(error instanceof Error ? error.message : 'Trace export failed')); process.exitCode = 1;
});
