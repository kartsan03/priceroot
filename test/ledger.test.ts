import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { post, verifyLedger } from '../examples/ledger.ts';
import { replay } from '../examples/valuation.ts';
import { canonicalJson, receiptSha256 } from '../src/receipt.ts';
import { quoteArgs } from './fixtures/mcp-quote.ts';

const good = { ...quoteArgs, price_usd: 103.66 };

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'priceroot-ledger-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, ledger: join(dir, 'ledger.jsonl'), csv: join(dir, 'valuations.csv'), receipt: await replay(good) };
}

test('reposting a receipt preserves both files and the full precision USD price', async t => {
  const { dir, ledger, csv, receipt } = await fixture(t);
  assert.equal(post(dir, good, receipt), 'recorded');
  const first = verifyLedger(dir);
  assert.deepEqual([...first.ids], [receipt.sha256]);
  assert.equal(post(dir, good, receipt), 'already recorded');
  assert.deepEqual(verifyLedger(dir, first.sha256), first);
  assert.deepEqual(JSON.parse(readFileSync(ledger, 'utf8')).receipt, receipt);
  assert.equal(readFileSync(csv, 'utf8'), 'mint,time,usdPerDisplayUnit,sha256\n' +
    [good.mint, good.time, receipt.decision.price_usd, receipt.sha256].join(',') + '\n');
});

test('hold, review, request substitution and rehashed contradictory evidence cannot open a ledger', async t => {
  const { dir, ledger, csv, receipt } = await fixture(t);
  for (const request of [quoteArgs, { ...quoteArgs, time: '2026-04-30T23:59:59Z' }]) {
    const ineligible = await replay(request);
    assert.throws(() => post(dir, request, ineligible), /not accepted/);
  }
  assert.throws(() => post(dir, quoteArgs, receipt), /not accepted/);
  const { sha256, ...body } = receipt;
  body.source.trades = [];
  assert.throws(() => post(dir, good, { ...body, sha256: receiptSha256(body) }), /not accepted/);
  assert.ok(!existsSync(ledger) && !existsSync(csv));
});

test('changed rows, changed receipts, duplicate lines and torn writes block verification and posting', async t => {
  const { dir, ledger, csv, receipt } = await fixture(t);
  post(dir, good, receipt);
  const line = readFileSync(ledger, 'utf8');
  const saved = JSON.parse(line);
  saved.row.usdPerDisplayUnit = 829;
  for (const bad of [canonicalJson(saved) + '\n', line.replace('nearest_trades', 'exact_trade'),
      line + line, line.slice(0, -1), '', '{\n']) {
    writeFileSync(ledger, bad);
    assert.throws(() => verifyLedger(dir));
    assert.throws(() => post(dir, good, receipt));
    assert.equal(readFileSync(ledger, 'utf8'), bad);
  }
  writeFileSync(ledger, line);
  writeFileSync(csv, 'changed\n');
  assert.throws(() => verifyLedger(dir), /CSV mismatch/);
  assert.throws(() => post(dir, good, receipt), /CSV mismatch/);
  assert.equal(readFileSync(csv, 'utf8'), 'changed\n');
});

test('a saved digest detects rollback even when the ledger and CSV agree', async t => {
  const { dir, ledger, csv, receipt } = await fixture(t);
  post(dir, good, receipt);
  const orig = [ledger, csv].map(file => readFileSync(file));
  const { sha256, ...body } = receipt;
  body.issued_at = '2026-12-06T22:55:00.000Z';
  post(dir, good, { ...body, sha256: receiptSha256(body) });
  const latest = verifyLedger(dir);
  assert.equal(latest.ids.size, 2);
  assert.equal(post(dir, good, receipt), 'already recorded');
  [ledger, csv].forEach((file, i) => writeFileSync(file, orig[i]));
  assert.throws(() => verifyLedger(dir, latest.sha256), /SHA-256 mismatch/);
});

test('a second writer cannot append while the ledger is locked', async t => {
  const { dir, ledger, receipt } = await fixture(t);
  mkdirSync(join(dir, '.writer'));
  assert.throws(() => post(dir, good, receipt), { code: 'EEXIST' });
  assert.equal(existsSync(ledger), false);
});
