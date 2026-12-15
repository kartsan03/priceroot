import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { temp, wallet } from './helpers.ts';

const wallet2 = '3'.repeat(32);
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
function fakeNode(dir: string, entry: string, args: string[], rates = 0) {
  const preload = `
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = ms => timeout(Math.min(ms, 25));
    let remaining = ${rates};
    globalThis.fetch = async (url, init) => {
      if (init.method === 'POST') {
        const { method } = JSON.parse(init.body);
        return Response.json({ result: method === 'getAccountInfo'
          ? { value: { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: { parsed: { type: 'mint', info: {} } } } }
          : null });
      }
      if (remaining > 0) { remaining--; return Response.json({}, {status: 429}); }
      const path = new URL(url).pathname;
      if (path.endsWith('/coins/list')) return Response.json([]);
      if (path.endsWith('/info')) return Response.json({ data: { attributes: {} } });
      if (path.endsWith('/trades')) {
        const id = path.split('/').at(-2);
        return Response.json({ data: [{ id, attributes: {
          block_timestamp: '2026-06-01T12:00:00Z', tx_hash: id, pool_address: 'Pool',
          from_token_address: 'So11111111111111111111111111111111111111112', to_token_address: 'Mint',
          to_token_amount: '1', from_token_amount: '1', price_to_in_usd: '2'
        } }] });
      }
      if (path.includes('/ohlcv/')) return Response.json({ data: { attributes: { ohlcv_list: [] } } });
      if (path.endsWith('/transfers')) {
        const id = path.split('/').at(-2);
        return Response.json({ data: [{ id, attributes: { block_timestamp: '2026-06-01T12:00:00Z',
          tx_hash: 'Receipt-' + id, direction: 'in', token_address: 'Mint', amount: '1', to_address: id } }] });
      }
      if (['/pools', '/trades/range'].some(end => path.endsWith(end))) return Response.json({ data: [] });
      throw new Error('Unexpected fake fetch: ' + path);
    };
  `;
  return spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload),
    fileURLToPath(new URL('../src/' + entry, import.meta.url)), ...args], {
    cwd: dir, encoding: 'utf8', timeout: 15_000,
    env: { ...process.env, COINGECKO_API_KEY: 'offline-cg', SOLANA_RPC_URL: 'https://rpc.invalid',
      CG_MIN_INTERVAL_MS: '0', RPC_MIN_INTERVAL_MS: '0', COINGECKO_CALL_CAP: '100' },
  });
}

test('wallet CLI writes the HTTP retry count to its summary', async t => {
  const dir = await temp(t), out = join(dir, 'out');
  const run = fakeNode(dir, 'cli.ts', ['--wallet', wallet, '--from', '2026-06-01', '--to', '2026-06-02', '--out', out], 2);
  assert.equal(run.status, 0, run.stderr || run.error?.message);
  const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'));
  assert.equal(summary.http_retries, 3); // Two CoinGecko retries plus the null transaction fallback.
});

test('drill injects 429 and timeout retries, exits after a flushed wallet write and resumes byte-identically', async t => {
  const dir = await temp(t), universe = join(dir, 'universe.json'), out = join(dir, 'out'), record = join(dir, 'record'), log = join(out, 'drill.jsonl');
  const u = JSON.parse(await readFile('eval/predeclared/universe_v1.json', 'utf8'));
  Object.assign(u, { wallets: [wallet, wallet2].map(wallet => ({ wallet })), window: { from: '2026-06-01', to: '2026-06-02' } });
  await writeFile(universe, JSON.stringify(u));
  const args = ['--universe', universe, '--out', out, '--record', record, '--log', log, '--cg-429-burst', '2', '--rpc-slow-once'];
  const stopArgs = [...args, '--stop-after-wallets', '1'];
  const stopped = fakeNode(dir, 'drill.ts', stopArgs);
  assert.equal(stopped.status, 75, stopped.stderr || stopped.error?.message);
  assert.deepEqual(await readdir(join(out, 'wallets')), [wallet + '.json']);
  await assert.rejects(readFile(join(out, 'summary.json')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(out, 'summary.md')), { code: 'ENOENT' });
  const file = join(out, 'wallets', wallet + '.json'), first = await readFile(file), before = await stat(file);
  assert.equal(JSON.parse(first.toString()).http_retries, 4);
  assert.equal(JSON.parse(first.toString()).eval.results.length, 1);
  assert.equal(JSON.parse(first.toString()).run.rows.length, 1);
  const readSteps = async () => (await readFile(log, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
  const steps = await readSteps();
  assert.deepEqual(steps.map(s => s.step), ['start', 'cg_429', 'cg_429', 'rpc_slow', 'retry', 'wallet_written', 'stop']);
  assert.deepEqual(steps[0].argv, stopArgs);
  assert.equal(steps[0].universe_sha256, digest(await readFile(universe)));
  assert.equal(steps[4].http_retries, 4);
  assert.equal(steps[6].exit_code, 75);

  const resumed = fakeNode(dir, 'drill.ts', args);
  assert.equal(resumed.status, 0, resumed.stderr || resumed.error?.message);
  assert.deepEqual(await readFile(file), first);
  assert.equal((await stat(file)).mtimeMs, before.mtimeMs);
  const summary = await readFile(join(out, 'summary.json'));
  const parsed = JSON.parse(summary.toString());
  assert.equal(parsed.http_retries, 6);
  assert.deepEqual(parsed.wallets.map(w => w.status), ['complete', 'complete']);
  assert.deepEqual(parsed.wallets.map(w => w.heldout_n), [1, 1]);
  const completed = await readSteps();
  assert.deepEqual(completed.slice(0, steps.length), steps);
  assert.deepEqual(completed.slice(steps.length).map(s => s.step), ['start', 'resume', 'retry', 'wallet_written', 'summary']);
  assert.equal(completed[steps.length + 1].wallets_reused, 1);
  assert.equal(completed[steps.length + 1].wallets_to_run, 1);
  assert.deepEqual(completed.at(-1), { at: completed.at(-1).at, step: 'summary', sha256: digest(summary),
    http_retries: 6, duplicate_event_ids: 0 });
  assert.ok(completed.every(s => new Date(s.at).toISOString() === s.at));
  const statuses = (await readFile(join(record, 'index.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line).status);
  assert.equal(statuses.filter(status => status === 429).length, 2);
  assert.equal(statuses.filter(status => status === 0).length, 1);

  const secondFile = join(out, 'wallets', wallet2 + '.json'), second = JSON.parse(await readFile(secondFile, 'utf8'));
  second.run.rows[0].event.id = JSON.parse(first.toString()).eval.results[0].event.id;
  await writeFile(secondFile, JSON.stringify(second));
  assert.equal(fakeNode(dir, 'drill.ts', args).status, 1);
  assert.equal((await readSteps()).at(-1).duplicate_event_ids, 1);
});
