import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { changeField, sealedRowCheck } from '../web/shell.js';

const web = (path: string) => readFile(new URL(`../web/${path}`, import.meta.url));
const read = async (path: string) => new Uint8Array(await web(path));
const DAY = '2026-12-07';
const ROWS = {
  recovered: { day: DAY, wallet: '9kGPGogkW5TbjVtRNBY6XbBNRguH93sjnvmURZR6qGiL', needle: '"price_usd": 317.87842533441983' },
  refusal: { day: DAY, wallet: '8e9bkF9q2cZqRpLqGNgimr19mhHarW7p1yvSreTC6qg6', needle: '"amount": "50694.436953"' },
};
const sha = (bytes: Uint8Array | Buffer) => createHash('sha256').update(bytes).digest('hex');
const ledger = async () => (await readFile(new URL('../eval/runs/ledger.jsonl', import.meta.url), 'utf8')).trim().split('\n').map(line => JSON.parse(line));

const NEWEST_DAY = '2026-12-13';
test('Verify Seal defaults to the newest 38/38 pack, and that pack is the one in the run ledger', async () => {
  const days = JSON.parse(String(await web('runs/daily.json')));
  const newest = [...days].sort((a: any, b: any) => b.seal.slot - a.seal.slot)[0];
  assert.equal(newest.day, NEWEST_DAY);
  assert.equal(newest.wallets.length, 38);
  assert.equal(newest.seal.file, `daily/pack-${NEWEST_DAY}.json`);
  const pack = await web(newest.seal.file.replace(/^/, 'runs/'));
  assert.ok(pack.length <= 500_000, 'pack stays small');
  assert.equal(sha(pack), newest.seal.sha256);
  const entry = (await ledger()).find(line => line.day === NEWEST_DAY && line.job === 'watchlist');
  assert.equal(entry.artifact_sha256, newest.seal.sha256);
  assert.equal(entry.artifact, 'pack.json');
  assert.equal(newest.seal.memo, `unpriced:v1:run:${newest.seal.sha256}`);
});

test('each inspector row hashes to the digest its sealed pack lists, and one changed digit breaks it', async () => {
  for (const [mode, row] of Object.entries(ROWS)) {
    const ok = await sealedRowCheck(row, read);
    assert.equal(ok.packOk, true, mode);
    assert.equal(ok.match, true, mode);
    assert.equal(ok.digest, ok.expected, mode);
    assert.equal(ok.digest, sha(await web(`runs/sealed/${DAY}/${row.wallet}/investigations.json`)));
    const broken = await sealedRowCheck(row, read, true);
    assert.equal(broken.match, false, mode);
    assert.notEqual(broken.digest, ok.digest);
  }
  assert.equal((await sealedRowCheck(ROWS.recovered, read, true)).value, '417.87842533441983');
  assert.equal((await sealedRowCheck(ROWS.refusal, read, true)).value, '60694.436953');
  const bytes = new TextEncoder().encode('{"a": "x", "price_usd": 9.5}');
  assert.equal(new TextDecoder().decode(changeField(bytes, '"price_usd": 9.5').bytes), '{"a": "x", "price_usd": 0.5}');
  assert.throws(() => changeField(bytes, '"missing": 1'), /not found/);
  const tiny = new TextEncoder().encode('{"price_usd": 0.00005403}');
  assert.equal(new TextDecoder().decode(changeField(tiny, '"price_usd": 0.00005403').bytes), '{"price_usd": 0.00006403}', 'leading zeros stay, so the edit is visible');
  await assert.rejects(sealedRowCheck({ ...ROWS.recovered, day: '2026-01-01' }, read), /not sealed/);
});

test('the numbers printed on the landing receipts are the sealed rows, rounded for people', async () => {
  const html = String(await web('index.html'));
  const rows = async (wallet: string) => JSON.parse(String(await web(`runs/sealed/${DAY}/${wallet}/investigations.json`)));
  const wxmr = (await rows(ROWS.recovered.wallet)).find((r: any) => r.event.symbol === 'wXMR');
  const { tier } = wxmr;
  assert.equal(tier.tier, 'nearest_trades');
  assert.ok(html.includes(`$${tier.price_usd.toFixed(2)}`), 'price');
  assert.equal(tier.details.count, 5);
  assert.equal(tier.details.max_offset_seconds, 7);
  assert.equal(tier.details.pools.length, 3);
  assert.ok(html.includes(`spread ${((tier.details.spread - 1) * 100).toFixed(2)}%`), 'spread');
  assert.ok(html.includes(`$${(tier.price_usd * Number(wxmr.event.amount)).toFixed(2)}`), 'row value');
  assert.ok(html.includes('Wrapped Monero · Dec 7, 18:57:56 UTC') && wxmr.event.time === '2026-12-07T18:57:56Z');

  const loa = (await rows(ROWS.refusal.wallet)).find((r: any) => r.event.symbol === 'LOA');
  assert.equal(loa.tier.result_type, 'refusal');
  assert.equal(loa.tier.cause, 'thin_evidence');
  assert.deepEqual(loa.tier.details.checks.map((c: any) => [c.half_width_seconds, c.count]), [[60, 0], [300, 0], [1800, 0]]);
  assert.equal(new Date(loa.tier.details.latest_observed_candle * 1000).toISOString().slice(0, 10), '2026-06-08');
  const profile = loa.trace.find((t: any) => t.tool === 'token_profile').result;
  assert.equal(profile.name, 'Law Of Attraction');
  assert.equal(profile.pools.length, 1);
  const [pool] = profile.pools;
  assert.equal(pool.name, 'LOA / USDC');
  assert.equal(pool.volume_24h_usd, 0);
  assert.ok(html.includes(`$${(pool.reserve_usd / 1e6).toFixed(1)}M reserve`), 'reserve');
  assert.ok(html.includes(`$${pool.price_usd.toFixed(6)} × 50,694 would have booked $${(pool.price_usd * Number(loa.event.amount)).toFixed(2)}`), 'naive value');
  assert.ok(html.includes('Law Of Attraction · Dec 7, 14:00:07 UTC') && loa.event.time === '2026-12-07T14:00:07Z');
  assert.doesNotMatch(html, /msg-user|bubble-user|b-user|b-bot|Message unpriced|class="thread"/, 'no chat chrome on the landing');
});
