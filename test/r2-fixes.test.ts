import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHandler } from '../api/recover.ts';
import { cgUrl } from '../src/http.ts';
import type { DataClient } from '../src/http.ts';
import { recoverSwap } from '../src/mcp.ts';
import { recoverySha256 } from '../src/recover.ts';
import { TOKEN_2022 } from '../src/tools/forensics.ts';
import { renderRun } from '../web/app.js';
import { quantityOf, recoveryDigest, recoveryRow, recoveryTamperField, refusalWhy, renderRecovery, rowStory } from '../web/inspect.js';
import { sealSteps } from '../web/seal.js';

const WALLET = 'Wa11et1111111111111111111111111111111111111', COSIGNER = 'CoSigner11111111111111111111111111111111111';
const MINT = 'Sca1ed111111111111111111111111111111111111', SIG = '4'.repeat(86) + 'Sc';
const at = Date.parse('2026-12-01T12:00:00Z') / 1000, fetched = '2026-12-01T12:00:00Z', fixed = () => Date.parse('2026-12-08T12:00:00Z');

// A Token-2022 swap: the wallet's balance rose by 1 unscaled token (multiplier 8, so 8 UI tokens) for 8 SOL at $100/SOL.
function scaledSwap(signers = [WALLET]): DataClient {
  const keys = [...signers.map(pubkey => ({ pubkey, signer: true })), { pubkey: 'TokenAccount1111111111111111111111111111111', signer: false }];
  const raw = { result: { blockTime: at, slot: 1, meta: { err: null, fee: 5000, preBalances: [9e9, ...keys.slice(1).map(() => 0)], postBalances: [1e9 - 5000, ...keys.slice(1).map(() => 0)],
    preTokenBalances: [], postTokenBalances: [{ accountIndex: keys.length - 1, mint: MINT, owner: WALLET, programId: TOKEN_2022, uiTokenAmount: { amount: '1000000', decimals: 6, uiAmountString: '1' } }] },
    transaction: { signatures: [SIG], message: { accountKeys: keys, instructions: [] } } } };
  const mint = { result: { value: { owner: TOKEN_2022, data: { parsed: { type: 'mint', info: { isInitialized: true, decimals: 6,
    extensions: [{ extension: 'scaledUiAmountConfig', state: { authority: null, multiplier: '8' } }] } } } } } };
  return { calls: 0, evidence: new Map(), fixtureMode: false,
    async cg(path, params = {}) {
      this.calls++; this.evidence!.set(cgUrl(path, params), { url: cgUrl(path, params), fetched_at: fetched });
      if (path === '/coins/list') return [];
      if (path === '/coins/solana/market_chart/range') return { prices: [[at * 1000, 100]] };
      throw new Error('Unscripted evidence request ' + path);
    },
    async rpc(key, method = 'getTransaction') {
      this.evidence!.set(`solana:${method}:jsonParsed:${method === 'getTransaction' ? 'v1:' : ''}${key}`, { url: method, fetched_at: fetched });
      return method === 'getAccountInfo' ? mint : raw;
    } };
}
async function recover(client: DataClient) {
  const handler = createHandler({ client: () => client, live: () => true, now: fixed });
  const req = Object.assign(Readable.from([JSON.stringify({ text: SIG })]), { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.9' }, socket: { remoteAddress: '127.0.0.1' } });
  const res = { code: 0, text: '', setHeader() {}, writeHead(code: number) { this.code = code; return this; }, end(text = '') { this.text = text; } };
  await handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
  assert.equal(res.code, 200);
  return JSON.parse(res.text);
}
const bodyOf = (recovery: any) => { const { sha256: _, ...rest } = structuredClone(recovery); return rest; };
const fact = (html: string, term: string) => html.match(new RegExp(`<dt>${term}</dt><dd>(?:<span[^>]*>)?([^<]*)`))?.[1];

test('a scaled-UI swap recovery carries the UI quantity, so 1 raw token × 8 for 8 SOL at $100 reads 8 tokens, $100 each, $800.00', async () => {
  const receipt = await recover(scaledSwap());
  assert.equal(receipt.tier.tier, 'counter_leg'); assert.equal(receipt.tier.price_usd, 100);
  assert.equal(receipt.amount, '1', 'amount stays the unscaled balance change');
  assert.deepEqual(receipt.quantity, { amount: '8', unit: 'UI', multiplier: 8 });
  assert.equal(receipt.sha256, recoverySha256(bodyOf(receipt)), 'quantity is inside the hashed body');
  assert.equal((await recoveryDigest(receipt, false)).digest, receipt.sha256, 'the page recomputes the same digest');
  const html = renderRecovery(receipt);
  assert.equal(fact(html, 'Paid'), '8 SOL'); assert.equal(fact(html, 'Received'), '8 token'); assert.equal(fact(html, 'Row value'), '$800.00');
  assert.match(html, /<span class="rc-value" data-figure title="100">\$100\.00<\/span><span class="rc-unit">per token<\/span>/);
  assert.match(html, /The wallet paid 8 SOL for 8 token in one swap\./);
  // MCP recover_swap returns the same quantity beside the unscaled amount.
  const out: any = await recoverSwap({ signature: SIG }, { recover: async () => ({ status: 200, body: receipt }) });
  assert.deepEqual(out.quantity, receipt.quantity); assert.equal(out.amount, '1');
});

test('a counter-leg receipt issued before quantity existed derives it from tier.details.token_amount without touching its bytes', async () => {
  const fresh = await recover(scaledSwap()), { quantity: _, ...older } = bodyOf(fresh);
  const receipt = { ...older, sha256: recoverySha256(older) }, before = JSON.stringify(receipt);
  assert.equal(quantityOf(recoveryRow(receipt)), 8);
  assert.equal(fact(renderRecovery(receipt), 'Row value'), '$800.00');
  assert.equal(fact(renderRecovery(receipt), 'Received'), '8 token');
  assert.equal(JSON.stringify(receipt), before); assert.equal((await recoveryDigest(receipt, false)).digest, receipt.sha256);
  // Rows without a counter leg keep the event amount.
  assert.equal(quantityOf({ event: { amount: '3' }, tier: { tier: 'nearest_trades' } }), '3');
});

test('a multi-signer refusal shows the engine reason and offers no tamper on a receipt with no number on the card', async () => {
  const receipt = await recover(scaledSwap([WALLET, COSIGNER]));
  assert.equal(receipt.tier.cause, 'ambiguous_input'); assert.equal(receipt.amount, null); assert.equal(receipt.quantity, null);
  assert.equal(receipt.tier.reason, 'Could not determine: ambiguous_input (Transaction needs one identifiable signing wallet).');
  const html = renderRecovery(receipt);
  assert.match(html, /Transaction needs one identifiable signing wallet/);
  assert.match(refusalWhy(receipt.tier), /Transaction needs one identifiable signing wallet\.$/);
  assert.doesNotMatch(html, /data-recovery-tamper/);
  assert.equal(recoveryTamperField(receipt), null);
  assert.equal((await recoveryDigest(receipt, false)).digest, receipt.sha256);
  await assert.rejects(recoveryDigest(receipt, true), /no number on the card/);
  // A refusal that still shows an amount tampers that digest-covered number, and the digest breaks.
  const shown = { ...bodyOf(receipt), amount: '12.5' }, sealed = { ...shown, sha256: recoverySha256(shown) };
  assert.equal(recoveryTamperField(sealed), 'amount'); assert.match(renderRecovery(sealed), /data-recovery-tamper/);
  const changed = await recoveryDigest(sealed, true);
  assert.notEqual(changed.digest, sealed.sha256); assert.notEqual(changed.body.amount, sealed.amount); assert.equal(changed.value, changed.body.amount);
  assert.equal(rowStory(recoveryRow(sealed)).tone, 'refused');
});

test('an interrupted scan with no rows says it stopped early, never that every or no $0 row was found', async () => {
  const run = JSON.parse(await readFile(new URL('../web/runs/ghmx.json', import.meta.url), 'utf8'));
  const stopped = { ...run, investigations: [], summary: { ...run.summary, extraction_complete: false, remaining: [], discovered: 0, investigated: 0 } };
  const html = renderRun(stopped, null);
  assert.match(html, /The scan stopped early, so undiscovered \$0 rows may remain in this window\./);
  assert.doesNotMatch(html, /Every \$0 row|No \$0 rows in this window|Run complete/);
  const found = renderRun({ ...stopped, summary: { ...stopped.summary, discovered: 3 } }, null);
  assert.match(found, /stopped early/); assert.doesNotMatch(found, /Every \$0 row|No \$0 rows in this window/);
  // A finished scan with nothing to price still says so plainly.
  const empty = renderRun({ ...stopped, summary: { ...stopped.summary, extraction_complete: true } }, null);
  assert.match(empty, /No \$0 rows in this window\./); assert.doesNotMatch(empty, /stopped early/);
});

test('seal steps run one at a time with both buttons locked, and Verify shows the published copy before it reads the memo', async () => {
  const log: string[] = []; let locked = false, release = () => {};
  const held = new Promise<void>(resolve => release = resolve);
  const steps = sealSteps({ show: async (on: boolean) => { log.push(`show:${on}`); if (on) await held; },
    verify: async () => { log.push('verify'); return 'verified'; }, lock: () => { locked = true; }, unlock: () => { locked = false; } });
  const tampering = steps.tamper(); assert.equal(locked, true);
  const verifying = steps.verify();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(log, ['show:true'], 'Verify waits for the digest in flight'); assert.equal(locked, true);
  release(); await tampering; assert.equal(locked, true, 'still locked while Verify is queued');
  assert.equal(await verifying, 'verified');
  assert.deepEqual(log, ['show:true', 'show:false', 'verify']); assert.equal(steps.edited, false); assert.equal(locked, false);
  // A failed step unlocks and does not block the next one.
  const failing = sealSteps({ show: async () => { throw new Error('offline'); }, verify: async () => 'ok', lock: () => { locked = true; }, unlock: () => { locked = false; } });
  await assert.rejects(failing.tamper(), /offline/); assert.equal(locked, false); assert.equal(await failing.verify(), 'ok');
  // The landing seal card uses the same steps for its two buttons.
  const shell = await readFile(new URL('../web/shell.js', import.meta.url), 'utf8');
  assert.match(shell, /const steps = sealSteps\(\{ show: showCopy,/);
  assert.match(shell, /button\.addEventListener\('click', \(\) => steps\.verify\(\)/); assert.match(shell, /tamper\.addEventListener\('click', \(\) => steps\.tamper\(\)/);
});

test('BYO model presets default OpenAI to Chat Completions-compatible gpt-6-luna and exclude incompatible/deprecated presets', async () => {
  const appJs = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
  assert.match(appJs, /openai:\{name:'OpenAI',models:\['gpt-6-luna','gpt-5\.6-sol','gpt-5\.6-luna'\]/);
  assert.doesNotMatch(appJs, /gpt-6\.1-terra|gpt-6\.2-sol|gemini-4-argon/);
  assert.match(appJs, /gemini:\{name:'Gemini',models:\['gemini-3\.8-flash','gemini-4-carbon','gemini-4-hydrogen'\]/);
});
