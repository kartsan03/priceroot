import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SEAL_PAYER, createHandler, sealRequest } from '../api/seal-rpc.ts';
import { verifyReceipt } from '../web/receipt.js';
import { changeOneDigit, changeReceiptDigit } from '../web/shell.js';

const sig = '4Db4VfqgZZX38tZBvDiXhybR9rSEM7v9cfqvE43CvmowaheyX3K5uptktaiVBGdwGBqkAj9oGN8Emh6QdGS3KF8j';
const txConfig = { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' };
const call = (method: string, params: unknown[]) => ({ jsonrpc: '2.0', id: 7, method, params });
const tx = (payer: string) => ({ meta: { err: null }, transaction: { message: { accountKeys: [{ pubkey: payer, signer: true }], instructions: [] } } });

async function post(handler: ReturnType<typeof createHandler>, body: unknown) {
  const req = Object.assign(Readable.from([typeof body === 'string' ? body : JSON.stringify(body)]), { method: 'POST' });
  const res = { code: 0, text: '', headers: {} as any, setHeader() {}, writeHead(code: number, headers = {}) { this.code = code; this.headers = headers; return this; }, end(text = '') { this.text = text; } };
  await handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
  return { code: res.code, body: res.text ? JSON.parse(res.text) : null, text: res.text };
}

test('the seal relay accepts exactly the two reads the page sends and nothing else', () => {
  assert.deepEqual(sealRequest(call('getTransaction', [sig, txConfig])), { method: 'getTransaction', params: [sig, txConfig] });
  assert.deepEqual(sealRequest(call('getSignaturesForAddress', [SEAL_PAYER, { limit: 100, commitment: 'confirmed' }])),
    { method: 'getSignaturesForAddress', params: [SEAL_PAYER, { limit: 100, commitment: 'confirmed' }] });
  for (const message of [
    call('getBalance', [SEAL_PAYER]), call('sendTransaction', ['AAAA']), call('getAccountInfo', [SEAL_PAYER]),
    call('getSignaturesForAddress', ['So11111111111111111111111111111111111111112', { limit: 100, commitment: 'confirmed' }]),
    call('getSignaturesForAddress', [SEAL_PAYER, { limit: 1000, commitment: 'confirmed' }]),
    call('getSignaturesForAddress', [SEAL_PAYER, { limit: 100, commitment: 'confirmed', before: sig }]),
    call('getTransaction', [sig, { ...txConfig, extra: 1 }]), call('getTransaction', ['not-a-signature', txConfig]),
    call('getTransaction', [sig]), [call('getTransaction', [sig, txConfig])], { ...call('getTransaction', [sig, txConfig]), jsonrpc: '1.0' },
  ]) assert.equal(sealRequest(message), null, JSON.stringify(message));
});

test('every packed seal was paid by the account the relay serves', async () => {
  const payers = new Set<string>();
  for (const file of (await readdir(new URL('../web/runs/', import.meta.url), { recursive: true })).filter(f => f.endsWith('.json'))) {
    for (const match of (await readFile(new URL(`../web/runs/${file}`, import.meta.url), 'utf8')).matchAll(/"fee_payer":\s*"([^"]+)"/g)) payers.add(match[1]);
  }
  assert.deepEqual([...payers], [SEAL_PAYER]);
});

test('the relay forwards to the server RPC, passes only seal-account transactions, and never echoes the RPC URL', async () => {
  const upstream = 'https://rpc.example/secret-path-key', sent: any[] = [];
  let reply: any = { jsonrpc: '2.0', id: 1, result: tx(SEAL_PAYER) };
  const fetcher = (async (url: string, init: any) => { sent.push({ url, body: JSON.parse(init.body), signal: init.signal }); return Response.json(reply); }) as unknown as typeof fetch;
  const handler = createHandler(fetcher, () => upstream);
  const ok = await post(handler, call('getTransaction', [sig, txConfig]));
  assert.equal(ok.code, 200); assert.equal(ok.body.id, 7); assert.deepEqual(ok.body.result, tx(SEAL_PAYER));
  assert.equal(sent[0].url, upstream); assert.deepEqual(sent[0].body.params, [sig, txConfig]); assert.ok(sent[0].signal instanceof AbortSignal);
  reply = { jsonrpc: '2.0', id: 1, result: tx('So11111111111111111111111111111111111111112') };
  assert.equal((await post(handler, call('getTransaction', [sig, txConfig]))).body.result, null);
  const refused = await post(handler, call('getBalance', [SEAL_PAYER]));
  assert.equal(refused.code, 400); assert.equal(sent.length, 2);
  reply = { jsonrpc: '2.0', id: 1, error: { code: 403, message: `Access forbidden at ${upstream}` } };
  const failed = await post(handler, call('getTransaction', [sig, txConfig]));
  assert.equal(failed.code, 502); assert.ok(!failed.text.includes('secret-path-key'));
  assert.equal((await post(handler, '{bad json')).code, 400);
});

test('tamper panel compares the daily pack bytes with the original published digest', async () => {
  const {checkSealBytes}=await import('../web/seal.js');
  const days=JSON.parse(await readFile(new URL('../web/runs/daily.json',import.meta.url),'utf8'));
  const {seal}=days[0],bytes=await readFile(new URL(`../web/runs/${seal.file}`,import.meta.url));
  const readPack=async (url:URL)=>{
    assert.ok(url.pathname.endsWith(seal.file));
    return new Response(bytes);
  };
  assert.deepEqual(await checkSealBytes(seal,false,readPack),{ matches:true, originalMatches:true });
  assert.deepEqual(await checkSealBytes(seal,true,readPack),{ matches:false, originalMatches:true });
  assert.deepEqual(await checkSealBytes(seal,true,async()=>new Response('wrong file')),{ matches:false, originalMatches:false });
});

test('"Change one digit" breaks the receipt and the sealed-file digest; undoing it restores both', async () => {
  const response = JSON.parse(await readFile(new URL('../web/runs/mcp_check_quote_sndk.json', import.meta.url), 'utf8'));
  const receipt = JSON.parse(response.result.content[0].text).receipt;
  const changed = changeReceiptDigit(receipt);
  assert.notEqual(changed.decision.price_usd, receipt.decision.price_usd);
  assert.deepEqual(await verifyReceipt(changed), { ok: false, reason: 'hash_mismatch' });
  assert.deepEqual(await verifyReceipt(receipt), { ok: true });
  const seal = JSON.parse(await readFile(new URL('../web/runs/seals.json', import.meta.url), 'utf8')).find((s: any) => s.kind === 'universe');
  const bytes = new Uint8Array(await readFile(new URL(`../web/runs/${seal.file}`, import.meta.url)));
  const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
  const edited = changeOneDigit(bytes);
  assert.equal(edited.filter((b, i) => b !== bytes[i]).length, 1);
  assert.equal(sha(bytes), seal.sha256); assert.notEqual(sha(edited), seal.sha256);
  assert.deepEqual(changeOneDigit(new TextEncoder().encode('a9')), new TextEncoder().encode('a0'));
});

test('the landing and the app carry CoinGecko attribution in its required wording and link', async () => {
  const shared = await readFile(new URL('../web/presentation.js', import.meta.url), 'utf8');
  assert.match(shared, /href="https:\/\/www\.coingecko\.com\/en\/api"[^>]*>Data provided by CoinGecko<\/a>/);
  for (const file of ['../web/shell.js', '../web/app.js']) {
    const text = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.match(text, /studioFooter\(\);/, file);
  }
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="tamper-seal"/); assert.match(html, /id="tamper-receipt"/);
});
