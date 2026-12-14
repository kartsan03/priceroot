import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ACTION_HEADERS, ACTIONS_RULES, attestMemo, createHandler, sealedPacks, walletKey } from '../api/actions.ts';
import { base58Decode, base58Encode, MEMO_PROGRAM } from '../src/seal.ts';

const SHA = 'bf0bfd4c68a7495af0d66e53602e08467ca9729cf695f25072c0bdf66cc01c50';
const WALLET = '9kGPGogkW5TbjVtRNBY6XbBNRguH93sjnvmURZR6qGiL';
const BLOCKHASH = base58Encode(new Uint8Array(32).fill(7));
const rpc = (calls: any[] = []) => (async (url: string, init: any) => {
  calls.push({ url, body: JSON.parse(init.body) });
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value: { blockhash: BLOCKHASH, lastValidBlockHeight: 9 } } }));
}) as typeof fetch;

async function call(handler: ReturnType<typeof createHandler>, method: string, path: string, body?: unknown, headers: Record<string, string> = { host: 'priceroot.example' }) {
  const req = Object.assign(Readable.from(body === undefined ? [] : [typeof body === 'string' ? body : JSON.stringify(body)]),
    { method, url: path, headers, socket: { remoteAddress: '127.0.0.1' } });
  const res = { code: 0, text: '', headers: {} as any, setHeader(k: string, v: string) { this.headers[k] = v; },
    writeHead(code: number, h = {}) { this.code = code; Object.assign(this.headers, h); return this; }, end(text?: string) { this.text = text ?? ''; } };
  await handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
  return { code: res.code, headers: res.headers, body: res.text ? JSON.parse(res.text) : null };
}
const corsOk = (headers: any) => {
  assert.equal(headers['Access-Control-Allow-Origin'], '*');
  assert.equal(headers['X-Action-Version'], ACTION_HEADERS['X-Action-Version']);
  assert.equal(headers['X-Blockchain-Ids'], 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');
  assert.match(headers['Access-Control-Allow-Methods'], /GET/);
  assert.match(headers['Access-Control-Allow-Methods'], /POST/);
  assert.match(headers['Access-Control-Expose-Headers'], /X-Action-Version/);
};

test('the shipped packs list starts with the newest sealed 38-wallet day', async () => {
  const [newest] = await sealedPacks();
  assert.deepEqual({ day: newest.day, sha256: newest.sha256, wallets: newest.wallets }, { day: '2026-12-13', sha256: SHA, wallets: 38 });
});

test('actions.json maps the action paths and every response carries the Actions CORS headers', async () => {
  const handler = createHandler({ fetcher: rpc() });
  const rules = await call(handler, 'GET', '/actions.json');
  assert.equal(rules.code, 200);
  assert.deepEqual(rules.body, ACTIONS_RULES);
  corsOk(rules.headers);
  const preflight = await call(handler, 'OPTIONS', '/api/actions/seal');
  assert.equal(preflight.code, 200);
  corsOk(preflight.headers);
});

test('GET describes the newest sealed pack with an absolute icon and one transaction link', async () => {
  const handler = createHandler({ fetcher: rpc() });
  const { code, headers, body } = await call(handler, 'GET', '/api/actions/seal', undefined, { host: 'priceroot.example', 'x-forwarded-proto': 'https' });
  assert.equal(code, 200);
  corsOk(headers);
  assert.equal(body.type, 'action');
  assert.equal(body.icon, 'https://priceroot.example/action-icon.png');
  const png = readFileSync(new URL('../web/action-icon.png', import.meta.url));
  assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47], 'the icon the action points at ships as a PNG');
  assert.match(body.title, /2026-12-13/);
  assert.match(body.description, /38 wallets/);
  assert.match(body.description, /after Verify on Solana shows match/);
  assert.match(body.description, /CoinGecko/);
  assert.equal(body.links.actions.length, 1);
  assert.deepEqual(body.links.actions[0], { type: 'transaction', label: 'Co-sign pack digest', href: `/api/actions/seal?sha256=${SHA}` });
  assert.equal((await call(handler, 'GET', `/api/actions/seal?sha256=${'0'.repeat(64)}`)).code, 404, 'only sealed digests');
  assert.equal((await call(handler, 'GET', '/api/actions/seal', undefined, { host: 'evil.example/"><x' })).body.icon, 'https://localhost/action-icon.png'.replace('https', 'http'));
});

test('POST returns an unsigned base64 Memo transaction for the caller wallet and never a signature', async () => {
  const calls: any[] = [];
  const handler = createHandler({ fetcher: rpc(calls), upstream: () => 'https://rpc.test' });
  const { code, headers, body } = await call(handler, 'POST', `/api/actions/seal?sha256=${SHA}`, { account: WALLET });
  assert.equal(code, 200);
  corsOk(headers);
  assert.equal(body.type, 'transaction');
  assert.equal(calls[0].url, 'https://rpc.test');
  assert.equal(calls[0].body.method, 'getLatestBlockhash');
  const tx = Buffer.from(body.transaction, 'base64');
  assert.equal(tx[0], 1, 'one signature slot');
  assert.ok(tx.subarray(1, 65).every(b => b === 0), 'left empty for the wallet to sign');
  const message = tx.subarray(65);
  assert.deepEqual([...message.subarray(0, 4)], [1, 0, 1, 2]);
  assert.equal(base58Encode(message.subarray(4, 36)), WALLET, 'the wallet pays and signs');
  assert.equal(base58Encode(message.subarray(36, 68)), MEMO_PROGRAM);
  assert.equal(base58Encode(message.subarray(68, 100)), BLOCKHASH);
  const memo = attestMemo(SHA);
  assert.deepEqual([...message.subarray(100, 104)], [1, 1, 0, memo.length]);
  assert.equal(message.subarray(104).toString('utf8'), memo);
});

test('POST rejects bad accounts, unknown digests, floods and a silent RPC with Action errors', async () => {
  const handler = createHandler({ fetcher: rpc(), perMinute: 5 });
  for (const account of [undefined, '', 'not-a-key', '0'.repeat(44), WALLET + 'x']) {
    const bad = await call(handler, 'POST', '/api/actions/seal', { account });
    assert.equal(bad.code, 400, String(account));
    assert.match(bad.body.message, /account/);
  }
  assert.equal(walletKey(WALLET), WALLET);
  assert.equal(base58Decode(WALLET).length, 32);
  const limited = await call(handler, 'POST', '/api/actions/seal', { account: WALLET });
  assert.equal(limited.code, 429);
  corsOk(limited.headers);
  assert.equal((await call(createHandler({ fetcher: rpc() }), 'POST', `/api/actions/seal?sha256=${'a'.repeat(64)}`, { account: WALLET })).code, 404);
  const silent = createHandler({ fetcher: (async () => new Response('{}', { status: 500 })) as typeof fetch });
  const failed = await call(silent, 'POST', '/api/actions/seal', { account: WALLET });
  assert.equal(failed.code, 502);
  assert.match(failed.body.message, /blockhash/);
});
