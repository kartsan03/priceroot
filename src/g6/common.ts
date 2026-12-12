import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import type { Message } from '../llm.ts';

export type Input = { id: string; wallet: string; mint: string; kind: string; text: string; hard: boolean; row_id: string };
export type Split = { seed: string; train: string[]; heldout: string[]; excluded: string[] };
export type Step = { id: string; step: number; kind: string; phase: string; messages: Message[]; tools: any[];
  force_finish: boolean; expected: { name: string; arguments: Record<string, any> } };
export type Prediction = { id: string; step: number; message: Message; latency_ms: number; error?: string; cost_usd?: number };
export const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export const key = (s: { id: string; step: number }) => JSON.stringify([s.id, s.step]);
export async function jsonl<T = any>(file: string): Promise<T[]> {
  return (await readFile(file, 'utf8')).split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
}
export async function optionalJsonl<T = any>(file: string): Promise<T[]> {
  try { return await jsonl<T>(file); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
}
export async function save(file: string, value: string) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file + '.tmp', value, { mode: 0o600 });
  await rename(file + '.tmp', file);
}
export const lines = (rows: unknown[]) => rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
export function limit(value?: string) {
  const n = value === undefined ? Infinity : Number(value);
  if (n !== Infinity && (!Number.isSafeInteger(n) || n < 0) || value !== undefined && n === Infinity) throw new Error('Invalid --limit');
  return n;
}

// The planner's schemas use this small JSON Schema subset. Do not coerce model values.
export function schemaValid(value: any, schema: any): boolean {
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (!types.some((t: string) => t === 'null' ? value === null : t === 'array' ? Array.isArray(value) :
    t === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value) :
    t === 'integer' ? Number.isSafeInteger(value) : t === 'number' ? typeof value === 'number' && Number.isFinite(value) : typeof value === t)) return false;
  if (schema.enum && !schema.enum.some((x: any) => JSON.stringify(x) === JSON.stringify(value))) return false;
  if (typeof value === 'number' && schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) return false;
  if (typeof value === 'string' && schema.maxLength !== undefined && value.length > schema.maxLength) return false;
  if (Array.isArray(value) && (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity) ||
    schema.uniqueItems && new Set(value.map(x => JSON.stringify(x))).size !== value.length || value.some(x => !schemaValid(x, schema.items)))) return false;
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if ((schema.required ?? []).some((k: string) => !(k in value))) return false;
    if (Object.entries(value).some(([k, v]) => schema.properties?.[k] ? !schemaValid(v, schema.properties[k]) : schema.additionalProperties === false)) return false;
  }
  return true;
}
export function validCall(message: any, tools: any[]) {
  const calls = message?.tool_calls, call = calls?.[0];
  if (message?.role !== 'assistant' || !Array.isArray(calls) || calls.length !== 1 || call?.type !== 'function' ||
    typeof call.id !== 'string' || !call.id || typeof call.function?.arguments !== 'string') return null;
  let args: any; try { args = JSON.parse(call.function.arguments); } catch { return null; }
  const schema = tools.find(t => t.function.name === call.function.name)?.function.parameters;
  if (!schema || !schemaValid(args, schema) || typeof args.reason !== 'string' || !args.reason.trim() || args.reason.length > 300 ||
    ['resolve_ticker', 'inactive_coin_lookup'].includes(call.function.name) && !args.query.trim()) return null;
  return { name: call.function.name as string, arguments: args };
}
