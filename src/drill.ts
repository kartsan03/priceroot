import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { main as batch } from './batch.ts';
import { envNumber } from './cli.ts';
import { CG_BASE, HttpClient, redact } from './http.ts';

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

export async function main(args = process.argv.slice(2)) {
  const { values: v } = parseArgs({ args, options: {
    universe: { type: 'string' }, out: { type: 'string' }, record: { type: 'string' }, log: { type: 'string' },
    'cg-429-burst': { type: 'string' }, 'rpc-slow-once': { type: 'boolean' }, 'stop-after-wallets': { type: 'string' },
  } });
  if (!v.universe || !v.out || !v.record || !v.log) throw new Error('Required: --universe --out --record --log');
  const burst = Number(v['cg-429-burst'] ?? 0), stop = Number(v['stop-after-wallets'] ?? 0);
  if (!Number.isSafeInteger(burst) || burst < 0 || !Number.isSafeInteger(stop) || (v['stop-after-wallets'] != null && stop < 1))
    throw new Error('Invalid --cg-429-burst or --stop-after-wallets');
  const bytes = await readFile(v.universe), universe = JSON.parse(bytes.toString('utf8')), digest = sha256(bytes);
  const walletDir = join(v.out, 'wallets');
  const saved = new Set(await readdir(walletDir).catch(error => { if (!missing(error)) throw error; return []; }));
  const pending: string[] = universe.wallets.map((w: { wallet: string }) => w.wallet).filter((wallet: string) => !saved.has(wallet + '.json'));
  const reused = universe.wallets.length - pending.length;
  await mkdir(dirname(v.log), { recursive: true });
  const log = await open(v.log, 'a+', 0o600);
  const step = (name: string, fields: Record<string, unknown> = {}) =>
    log.appendFile(redact(JSON.stringify({ at: new Date().toISOString(), step: name, ...fields })) + '\n');
  try {
    const history = (await log.readFile('utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
    if (history.some(entry => entry.step === 'start' && entry.universe_sha256 !== digest)) throw new Error('Drill log belongs to a different universe');
    let remaining = burst - history.filter(entry => entry.step === 'cg_429').length;
    let slow = v['rpc-slow-once'] && !history.some(entry => entry.step === 'rpc_slow');
    await step('start', { argv: args, universe_sha256: digest });
    if (reused) await step('resume', { wallets_reused: reused, wallets_to_run: pending.length });
    let started = 0, written = 0;
    const summary = await batch(['--universe', v.universe, '--out', v.out, '--record', v.record], {
      client: () => {
        const wallet = pending[started++];
        return new HttpClient({ cacheDir: join(v.record!, 'cache'), recordDir: v.record,
          callCap: envNumber('COINGECKO_CALL_CAP', 400), fetch: async (url, init) => {
            if (init?.method === 'GET' && String(url).startsWith(CG_BASE + '/') && remaining > 0) {
              remaining--;
              await step('cg_429', { wallet });
              return Response.json({}, { status: 429 });
            }
            if (init?.method === 'POST' && slow) {
              slow = false;
              await step('rpc_slow', { wallet });
              // Simulate a reply after HttpClient's 30-second deadline, honoring fetch cancellation.
              await delay(31_000, undefined, { signal: init.signal });
              return Response.json({ result: null });
            }
            return fetch(url, init);
          } });
      },
      walletWritten: async ({ wallet, http_retries }) => {
        await step('retry', { wallet, http_retries });
        await step('wallet_written', { wallet });
        if (++written === stop) {
          await step('stop', { wallets_written: written, exit_code: 75 });
          await log.sync();
          process.exit(75);
        }
      },
    });
    const seen = new Set<string>(), duplicates = new Set<string>();
    for (const { wallet } of summary.wallets) {
      const saved = JSON.parse(await readFile(join(walletDir, wallet + '.json'), 'utf8'));
      for (const { event } of [...(saved.run?.rows ?? []), ...(saved.eval?.results ?? [])]) {
        if (seen.has(event.id)) duplicates.add(event.id);
        seen.add(event.id);
      }
    }
    await step('summary', { sha256: sha256(await readFile(join(v.out, 'summary.json'))),
      http_retries: summary.http_retries, duplicate_event_ids: duplicates.size });
    if (duplicates.size) throw new Error('Duplicate event ids in completed drill');
    return summary;
  } finally { await log.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(error => { console.error(redact(error instanceof Error ? error.message : 'Drill failed')); process.exitCode = 1; });
