import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { buildOutputs, decimal, koinlyCsv, writeOutputs } from '../src/outputs.ts';
import type { RunResult } from '../src/run.ts';
import type { Investigation } from '../src/types.ts';
import { answer, env, event, marketUrl, temp, tier, wallet } from './helpers.ts';

function result(rows?: Investigation[]): RunResult {
  return { rows: rows ?? [{ event, tier, decision: answer as Investigation['decision'], trace: [] }], summary: {
    wallet, from: '2026-06-01', to: '2026-06-02', extraction_complete: true, discovered: 1, investigated: 1,
    coingecko_calls: 0, warnings: [], remaining: [],
  } };
}

test('Koinly exports precisely Date,Rate in UTC with plain decimal, including tiny values', () => {
  const row = result().rows[0];
  const text = koinlyCsv([{ ...row, event: { ...event, time: '2026-06-01T14:00:00+02:00' }, decision: { ...row.decision, price_usd: 1e-9 } }]);
  assert.equal(text, 'Date,Rate\r\n2026-06-01 12:00:00,0.000000001\r\n');
  assert.equal(decimal(1e21), '1000000000000000000000');
  assert.equal(decimal(1.23e-7), '0.000000123');
});

test('exports are per mint, skip escalations and null prices, deduplicate identical rates and flag conflicting same-second rates', () => {
  const first = result().rows[0];
  const second = { ...first, event: { ...event, id: 'second', mint: 'SecondMint' } };
  const flagged = { ...first, event: { ...event, id: 'flagged', mint: 'FlaggedMint' }, decision: { ...first.decision, escalate: true } };
  const files = buildOutputs(result([first, { ...first, event: { ...event, id: 'duplicate' } }, second, flagged]));
  assert.ok(files['koinly/UnlistedMint.csv']); assert.ok(files['koinly/SecondMint.csv']); assert.equal(files['koinly/FlaggedMint.csv'], undefined);
  assert.equal(files['koinly/UnlistedMint.csv'].split('\r\n').length, 3);
  const conflicting = buildOutputs(result([first, { ...first, event: { ...event, id: 'different' }, decision: { ...first.decision, price_usd: 9 } }]));
  assert.equal(conflicting['koinly/UnlistedMint.csv'], undefined);
  assert.equal(JSON.parse(conflicting['escalations.json']).length, 2);
});

test('report escapes hostile text, attributes data, includes trace and links; outputs redact all active credentials', async t => {
  const secret = env(t, 'COINGECKO_API_KEY'), rpcSecret = env(t, 'SOLANA_RPC_URL');
  const row = result().rows[0];
  const files = buildOutputs(result([{ ...row, event: { ...event, symbol: '<script>bad()</script>', amount: '=attack' },
    decision: { ...row.decision, reason: `${secret} ${rpcSecret}` }, trace: [{ tool: 'example', input: {}, result: { reflected: secret } }] }]));
  const all = JSON.stringify(files);
  assert.ok(!all.includes(secret)); assert.ok(!all.includes(rpcSecret));
  assert.ok(files['report.html'].includes('&lt;script&gt;')); assert.ok(!files['report.html'].includes('<script>bad'));
  assert.match(files['report.html'], /Data provided by CoinGecko/); assert.match(files['report.html'], /On-chain data provided by GeckoTerminal/);
  assert.match(files['report.html'], /data-logo-slot/); assert.match(files['report.html'], /Sources and tool trace/);
  assert.ok(files['events.csv'].includes("'=attack")); assert.ok(files['report.html'].includes(marketUrl));
  const dir = await temp(t);
  await writeOutputs(dir, result());
  assert.ok((await readdir(dir)).includes('report.html'));
  assert.equal(await readFile(join(dir, 'koinly/UnlistedMint.csv'), 'utf8'), 'Date,Rate\r\n2026-06-01 12:00:00,2\r\n');
  await writeOutputs(dir, result([{ ...row, decision: { ...row.decision, escalate: true } }]));
  assert.deepEqual(await readdir(join(dir, 'koinly')), [], 'accepted rates from an earlier run must not survive escalation');
});

test('range-only and refusal rows cannot enter Koinly even with a misleading decision price', () => {
  const row = result().rows[0];
  const range = { ...row, tier: { ...row.tier, tier: 'candle_range' as const, result_type: 'range' as const,
    price_usd: null, band: [1, 3] as [number, number], mid_usd: 2 } };
  const refusal = { ...row, event: { ...event, id: 'refusal' }, tier: { ...row.tier,
    tier: 'could_not_determine' as const, result_type: 'refusal' as const, price_usd: null } };
  assert.equal(koinlyCsv([range, refusal]), 'Date,Rate\r\n');
  const files = buildOutputs(result([range]));
  assert.ok(!Object.keys(files).some(k => k.startsWith('koinly/')));
  assert.match(files['report.html'], /Range \$1 … \$3 \(mid \$2\)/);
  assert.match(files['events.csv'], /range/); assert.match(files['events.csv'], /2026-06-01T12:00:00Z/);
});
