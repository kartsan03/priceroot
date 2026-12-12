import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable, Writable } from 'node:stream';
import { createMcpHandler, serveStdio } from '../src/mcp.ts';
import { buildQuoteReceipt, canonicalJson, receiptSha256, verifyReceipt } from '../src/receipt.ts';
import { canonicalJson as browserCanonicalJson, verifyReceipt as browserVerifyReceipt } from '../web/receipt.js';
import { client, httpQuote, now, quoteArgs, quoteCall } from './fixtures/mcp-quote.ts';
import { env, runCli, temp } from './helpers.ts';

const fixture = async (name: string) => JSON.parse(await readFile(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const quote = (reply: any) => JSON.parse(reply.result.content[0].text);
const good = { ok: true };
const changed = { ok: false, reason: 'hash_mismatch' };
const shape = { ok: false, reason: 'shape' };
const handler = createMcpHandler({ client, now });
async function check(receipt: any, expected = good) {
  assert.deepEqual(verifyReceipt(receipt), expected);
  assert.deepEqual(await browserVerifyReceipt(receipt), expected);
}
const refusal = () => handler(quoteCall({ ...quoteArgs, time: '2026-04-30T23:59:59Z' })).then(quote);

test('fixture-backed check_quote receipt verifies through the handler and the HTTP body', async () => {
  const direct = quote(await handler(quoteCall()));
  const http = quote(await httpQuote());
  await check(direct.receipt);
  await check(http.receipt);
  const listed = await handler({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.match(listed.result.tools.find((item: any) => item.name === 'check_quote').description, /SHA-256 receipt/);
  assert.deepEqual(http, direct);
  const { receipt } = direct;
  assert.equal(receipt.issued_at, new Date(now()).toISOString());
  assert.equal(receipt.unit.multiplier_effective_time, null);
  assert.equal(receipt.unit.multiplier_effective_time_status, 'not_set');
  assert.match(receipt.unit.multiplier_source, /solscan\.io\/token\//);
  assert.equal(receipt.unit.multiplier, direct.tier.details.multiplier);
  assert.deepEqual(receipt.source.pools, [...direct.tier.details.pools].sort());
  assert.equal(receipt.source.trades.length, direct.tier.details.count);
  assert.equal(receipt.evidence_cutoff, new Date(Math.max(...direct.tier.evidence.map((entry: any) => Date.parse(entry.fetched_at)))).toISOString());
  assert.deepEqual(receipt.evidence_window, { from: '2026-12-04T16:59:00.000Z', to: '2026-12-04T17:01:00.000Z' });
});

test('scheduled mint multiplier receipts distinguish past, future, and absent schedules', async () => {
  let accountReads = 0;
  const scheduled = (at?: number) => () => {
    const source = client(), rpc = source.rpc.bind(source);
    source.rpc = async (...args) => {
      accountReads++;
      const data = await rpc(...args);
      const state = data.result.value.data.parsed.info.extensions.find((ext: any) => ext.extension === 'scaledUiAmountConfig').state;
      if (at === undefined) {
        delete state.newMultiplier;
        delete state.newMultiplierEffectiveTimestamp;
      } else {
        state.newMultiplierEffectiveTimestamp = at;
      }
      return data;
    };
    return source;
  };
  const query = Date.parse(quoteArgs.time) / 1000;
  const expectedMultiplier = (await fixture('receipt_golden')).unit.multiplier;
  const schedules = [[query, 'read'], [query + 60, 'after_query'], [Number.MAX_SAFE_INTEGER, 'after_query'],
    [undefined, 'not_set'], [-60, 'not_set']] as const;
  for (const [at, status] of schedules) {
    const { receipt } = quote(await createMcpHandler({ client: scheduled(at), now })(quoteCall()));
    assert.equal(receipt.unit.multiplier_effective_time_status, status);
    assert.equal(receipt.unit.multiplier_effective_time, status === 'read' ? new Date(query * 1000).toISOString() : null);
    assert.equal(receipt.unit.multiplier, expectedMultiplier);
    await check(receipt);
  }
  assert.equal(accountReads, schedules.length);
});

test('receipt status distinguishes skipped scaling from an available check without a multiplier', async () => {
  const { receipt: skipped, ...result } = await refusal();
  assert.equal(skipped.unit.multiplier_effective_time_status, 'not_read');
  await check(skipped);
  const failedScale = createMcpHandler({ client: () => {
    const source = client();
    source.rpc = async () => ({ result: { value: null } });
    return source;
  }, now });
  const failed = quote(await failedScale(quoteCall())).receipt;
  assert.equal(failed.unit.multiplier_effective_time_status, 'not_read');
  assert.equal(failed.unit.multiplier_effective_time, null);
  await check(failed);
  const noMultiplier = buildQuoteReceipt(result, { now: now(),
    trace: [{ tool: 'scaled_amount_check', input: {}, result: { status: 'ok', multiplier: null } }] });
  assert.equal(noMultiplier.unit.multiplier, null);
  assert.equal(noMultiplier.unit.multiplier_effective_time, null);
  assert.equal(noMultiplier.unit.multiplier_effective_time_status, 'no_multiplier');
  await check(noMultiplier);
});

test('wire redaction preserves the receipt hash in both HTTP and stdio', async t => {
  const secret = env(t, 'OPENAI_API_KEY', 'receipt-test-private-secret');
  const withCredentials = () => {
    const source = client(), cg = source.cg.bind(source);
    source.cg = async (...args) => {
      const data = await cg(...args);
      for (const [key, evidence] of source.evidence) {
        if (key.includes('/trades/range')) evidence.url = `https://example.test/${secret}?key=query-secret&token=last-secret`;
      }
      return data;
    };
    return source;
  };
  const safe = 'https://example.test/[redacted]?key=[redacted]&token=[redacted]';
  const reply = await httpQuote(createMcpHandler({ client: withCredentials, now }));
  let stdout = '';
  await serveStdio({ client: withCredentials, now }, Readable.from([JSON.stringify(quoteCall())]),
    new Writable({ write(chunk, _, done) { stdout += chunk.toString(); done(); } }));
  for (const result of [reply, JSON.parse(stdout)]) {
    const { receipt, tier } = quote(result);
    assert.ok(tier.evidence_urls.includes(safe));
    assert.ok(receipt.source.evidence_urls.includes(safe));
    assert.doesNotMatch(JSON.stringify(result), /receipt-test-private-secret|query-secret|last-secret/);
    await check(receipt);
  }
  assert.deepEqual(JSON.parse(stdout), reply);
});

test('single-field receipt edits break the digest in both consumers', async () => {
  const { receipt } = quote(await handler(quoteCall()));
  const edits: Array<[string, (value: any) => void]> = [
    ['mint', r => r.question.mint = 'So11111111111111111111111111111111111111112'],
    ['time', r => r.question.time = '2026-12-04T17:10:00.000Z'],
    ['quote', r => r.question.quoted_price_usd += 1],
    ['declared unit', r => r.question.declared_unit = 'raw'],
    ['verdict', r => r.decision.verdict = 'consistent'],
    ['price', r => r.decision.price_usd += 1],
    ['ratio', r => r.decision.ratio += 1],
    ['multiplier', r => r.unit.multiplier += 1],
    ['effective time status', r => r.unit.multiplier_effective_time_status = 'after_query'],
    ['pool', r => r.source.pools[0] += 'A'],
    ['cutoff', r => r.evidence_cutoff = '2026-12-04T17:15:00.000Z'],
  ];
  for (const [field, edit] of edits) {
    const altered = structuredClone(receipt);
    edit(altered);
    assert.notEqual(canonicalJson(altered), canonicalJson(receipt), field);
    await check(altered, changed);
  }
  const refused = (await refusal()).receipt;
  await check({ ...refused, refusal: { ...refused.refusal, cause: 'no_market' } }, changed);
});

test('reordered nested keys verify and malformed receipts fail shape checking', async () => {
  const { receipt } = quote(await handler(quoteCall()));
  const reverse = (value: any): any => Array.isArray(value) ? value.map(reverse) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverse(item)])) : value;
  const reordered = reverse(receipt);
  assert.notEqual(JSON.stringify(receipt), JSON.stringify(reordered));
  await check(reordered);
  const missing = structuredClone(receipt);
  delete missing.unit.multiplier_effective_time_status;
  const extra = structuredClone(receipt);
  extra.source.other = null;
  const wrongType = structuredClone(receipt);
  wrongType.decision.price_usd = '103.66';
  const { sha256, ...invalidStatus } = structuredClone(receipt);
  invalidStatus.unit.multiplier_effective_time_status = 'unknown';
  for (const bad of [missing, extra, wrongType, { ...invalidStatus, sha256: receiptSha256(invalidStatus) },
    { ...receipt, receipt_version: 'priceroot.check_quote.receipt.v2' }]) await check(bad, shape);
});

test('refusal is typed, and the now input resolves to the injected UTC time', async () => {
  const { receipt } = await refusal();
  assert.equal(receipt.refusal.cause, 'pre_coverage');
  assert.equal(receipt.decision.price_usd, null);
  assert.equal(receipt.evidence_cutoff, null);
  assert.equal(receipt.evidence_window, null);
  assert.deepEqual(receipt.source, { kind: null, pools: [], trades: [], evidence_urls: [] });
  await check(receipt);
  const before = Date.parse('2026-04-30T23:59:59Z');
  const atNow = quote(await createMcpHandler({ client, now: () => before })(quoteCall({ ...quoteArgs, time: 'now' }))).receipt;
  assert.equal(atNow.question.time, new Date(before).toISOString());
  assert.equal(atNow.issued_at, atNow.question.time);
  await check(atNow);
});

test('receipt golden pins the UTF-8 digest and the fixture-backed evidence', async () => {
  const golden = await fixture('receipt_golden');
  assert.equal(golden.sha256, '0256e1125dbfd0a3299332aeb7434fa6f6ae922b2eedfcd0b801a52254211d94');
  const { sha256, ...body } = golden;
  assert.equal(receiptSha256(body), sha256);
  assert.deepEqual(quote(await httpQuote()).receipt, golden);
  const packed = JSON.parse(await readFile(new URL('../web/runs/mcp_check_quote_sndk.json', import.meta.url), 'utf8'));
  assert.deepEqual(packed, await httpQuote());
  await check(golden);
  await check(quote(packed).receipt);
  const special = { '2': 'second', '10': 'first', 'é': [undefined, -0, 1e-7], '🙂': { q: '"', missing: undefined }, '\uE000': 1 };
  const expected = '{"10":"first","2":"second","é":[null,0,1e-7],"🙂":{"q":"\\""},"\uE000":1}';
  assert.equal(canonicalJson(special), expected);
  assert.equal(browserCanonicalJson(special), expected);
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(() => canonicalJson([bad]), TypeError);
    assert.throws(() => browserCanonicalJson({ bad }), TypeError);
  }
});

test('check_quote adds only a receipt to the pinned main response', async () => {
  const { receipt, ...legacy } = quote(await handler(quoteCall()));
  await check(receipt);
  assert.deepEqual(legacy, await fixture('receipt_main_quote'));
});

test('receipt CLI verifies a bare receipt and JSON-RPC response and rejects missing receipts', async t => {
  const dir = await temp(t);
  const run = (file: string) => runCli(dir, ['src/receipt.ts', 'verify', file]);
  for (const file of ['test/fixtures/receipt_golden.json', 'web/runs/mcp_check_quote_sndk.json']) {
    const result = await run(file);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^ok [0-9a-f]{64}\n$/);
  }
  const bad = await run('test/fixtures/receipt_main_quote.json');
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, 'mismatch shape\n');
});
