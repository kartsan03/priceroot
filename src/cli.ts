import { ask } from './ask.ts';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { methodVersion } from './method.ts';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { HttpClient, redact } from './http.ts';
import { FixtureClient } from './fixtures.ts';
import { run } from './run.ts';
import type { RunOptions } from './run.ts';
import { writeOutputs } from './outputs.ts';
import { demo } from './demo.ts';
import { plannerOptions } from './llm.ts';

export function envNumber(name: string, fallback: number): number {
  const value = process.env[name];
  const n = value === undefined || value === '' ? fallback : Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid ${name}`);
  return n;
}

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({ args, options: {
    method: { type: 'string' }, ask: { type: 'string' }, wallet: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, out: { type: 'string' },
    'max-events': { type: 'string' }, fixtures: { type: 'string' }, record: { type: 'string' }, planner: { type: 'string' }, demo: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('PriceRoot: exact-second USD prices for Solana rows your tax tool left at $0.\nnode src/cli.ts --ask "<text>" [--planner fixed|llm] [--out <dir>]\nnode src/cli.ts --wallet <Solana address> --from YYYY-MM-DD --to YYYY-MM-DD [--method v1|v2] [--max-events 50] [--planner fixed|llm] [--fixtures <dir> | --record <dir>] --out out/<wallet>\n--to is exclusive UTC. Environment: COINGECKO_API_KEY, SOLANA_RPC_URL, CG_MIN_INTERVAL_MS, RPC_MIN_INTERVAL_MS (live mode only). LLM: OPENAI_API_KEY, OPENAI_MODEL, OPENAI_INPUT_USD_PER_M, OPENAI_OUTPUT_USD_PER_M; COST_CAP_USD defaults to 0.10 per process.');
    return;
  }
  if (values.fixtures && values.record) throw new Error('Use either --fixtures or --record');
  methodVersion(values.method);
  const planner = await plannerOptions(values.planner, values.fixtures, values.record);
  if (values.ask !== undefined) {
    if (methodVersion(values.method) === 'v1') throw new Error('--ask requires --method v2');
    const result = await ask(values.ask, { ...planner, http: values.fixtures ? new FixtureClient(values.fixtures) : new HttpClient({ callCap: envNumber('COINGECKO_CALL_CAP', 400), recordDir: values.record }) });
    const json = redact(JSON.stringify(result, null, 2));
    if (values.out) { await mkdir(values.out, { recursive: true }); await writeFile(join(values.out, 'ask.json'), json + '\n', { mode: 0o600 }); }
    console.log(json); return result;
  }
  if (values.demo) {
    const result = await demo(message => console.log(redact(JSON.stringify(message))));
    const files = await writeOutputs(values.out ?? 'out/demo', result);
    console.log(JSON.stringify({ type: 'complete', summary: result.summary, files }));
    return;
  }
  if (!values.wallet || !values.from || !values.to) throw new Error('Required: --wallet, --from, --to (see --help)');
  const options: RunOptions = { wallet: values.wallet, from: values.from, to: values.to,
    method: methodVersion(values.method), maxEvents: Number(values['max-events'] ?? 50) };
  const http = values.fixtures ? new FixtureClient(values.fixtures) : new HttpClient({ callCap: envNumber('COINGECKO_CALL_CAP', 400), recordDir: values.record });
  const result = await run(options, { ...planner, http,
    progress: message => console.log(redact(JSON.stringify(message))) });
  const summary = { ...result.summary, http_retries: http instanceof HttpClient ? http.retries : 0 };
  const files = await writeOutputs(values.out ?? `out/${options.wallet}`, { ...result, summary });
  console.log(redact(JSON.stringify({ type: 'complete', summary, files })));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(redact(error instanceof Error ? error.message : 'Run failed')); process.exitCode = 1; });
}
