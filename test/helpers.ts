import { mkdir, mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Event, RecordRow, Tier } from '../src/types.ts';
import type { Extraction } from '../src/events.ts';

export const wallet = '22222222222222222222222222222222';
export const time = '2026-06-01T12:00:00Z';
export const event: Event = { id: 'event-1', kind: 'receipt', time, mint: 'UnlistedMint', symbol: 'DROP', amount: '10', counterparty: 'Sender', tx_hash: 'ReceiptTx' };
export const marketUrl = 'https://pro-api.coingecko.com/api/v3/synthetic';
export const tier: Tier = { tier: 'nearest_trades', result_type: 'point', context: [], evidence: [{ url: marketUrl, fetched_at: time }], price_usd: 2, confidence: 0.65, evidence_urls: [marketUrl], reason: 'Synthetic candle' };
export const answer = { category: 'unsolicited_receipt', price_usd: 2, tier_used: 'nearest_trades', confidence: 0.6, escalate: false, reason: 'Synthetic evidence supports this receipt.', evidence_urls: [marketUrl] };
export function trade(id = 'trade-1', patch: Record<string, unknown> = {}): RecordRow {
  return { id, source_url: marketUrl, attributes: { block_timestamp: time, tx_hash: id,
    from_token_address: 'QuoteMint', to_token_address: event.mint,
    from_token_amount: '2', to_token_amount: '10', price_from_in_usd: '10', price_to_in_usd: '2',
    volume_in_usd: '20', tx_from_address: 'Wallet-' + id, pool_address: 'Pool', ...patch } };
}
export function transfer(id = 'receipt-1', patch: Record<string, unknown> = {}): RecordRow {
  return { id, attributes: { block_timestamp: time, tx_hash: 'ReceiptTx', direction: 'in', token_address: event.mint,
    amount: '10', amount_raw: '10000000', decimals: 6, symbol: 'DROP', from_address: 'Sender', to_address: wallet, ...patch } };
}
export function extraction(patch: Partial<Extraction> = {}): Extraction {
  return { events: [event], trades: [], transfers: [], coins: [], complete: true, warnings: [], from: '2026-06-01', to: '2026-06-02', ...patch };
}
export async function temp(t: TestContext): Promise<string> {
  await mkdir('/tmp/priceroot_test_tmp', { recursive: true });
  const dir = await mkdtemp('/tmp/priceroot_test_tmp/test-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
export async function runCli(dir: string, args: string[]) {
  const stdout = join(dir, 'stdout.txt'), stderr = join(dir, 'stderr.txt');
  // Capture output without sockets so the CLI also runs in restricted test environments.
  const out = await open(stdout, 'w');
  try {
    const err = await open(stderr, 'w');
    try {
      const { error, status } = spawnSync(process.execPath, args, { stdio: ['ignore', out.fd, err.fd] });
      if (error) throw error;
      return { status, stdout: await readFile(stdout, 'utf8'), stderr: await readFile(stderr, 'utf8') };
    } finally { await err.close(); }
  } finally { await out.close(); }
}
export function env(t: TestContext, name: string, value = randomUUID()): string {
  const before = process.env[name];
  process.env[name] = value;
  t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  return value;
}
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

export const fixtureDir = new URL('./fixtures/', import.meta.url).pathname;
// Recorded 2026-12-04 API answers. The committed subset covers the wallets listed in fixtures/summary.json;
// UNPRICED_FIXTURES_1204 may point at a complete private recording to replay every wallet.
export const recording = process.env.UNPRICED_FIXTURES_1204 || fixtureDir;
export const recorded = JSON.parse(await readFile(new URL('./fixtures/events.json', import.meta.url), 'utf8'));
