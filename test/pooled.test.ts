import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pooledSources, pooledSummary, extractFresh, main, OUTPUT } from '../src/pooled.ts';
import { priceError } from '../src/evalpack.ts';

const json = async (file: string) => JSON.parse(await readFile(file, 'utf8'));
const median = (values: number[]) => { const s = [...values].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

test('the committed pooled benchmark is exactly what the committed rows give', async () => {
  assert.deepEqual(await json(OUTPUT), await pooledSummary());
  assert.equal((await main(['--check'])).n, 1184);
});

test('pooled numbers recompute from scratch: n, medians, tails and per-run counts', async () => {
  const pooled = await json(OUTPUT), sources = await pooledSources(), rows = sources.flatMap(s => s.rows);
  assert.equal(rows.length, pooled.pooled.n);
  assert.equal(pooled.sources.reduce((sum: number, s: any) => sum + s.n, 0), pooled.pooled.n);
  assert.equal(new Set(rows.map(r => `${r.wallet}|${r.event_id}`)).size, rows.length);
  assert.ok(rows.every(r => r.cause_class !== 'launch_window' && r.agent_result_type === 'point'));
  const agent = rows.map(r => r.agent_market_error_pct), naive = rows.map(r => r.naive_market_error_pct);
  assert.equal(pooled.pooled.agent.median, median(agent));
  assert.equal(pooled.pooled.naive.median, median(naive));
  assert.equal(pooled.pooled.agent.over_20, agent.filter(v => v > 20).length);
  assert.equal(pooled.pooled.naive.over_20, naive.filter(v => v > 20).length);
  assert.equal(pooled.pooled.agent.share_gt_20, pooled.pooled.agent.over_20 / rows.length);
  assert.deepEqual(pooled.pooled.agent.display, { median: '1.14%', share_gt_20: '1.69%', interval: '0.76% to 1.62%' });
  assert.deepEqual(pooled.pooled.naive.display, { median: '11.9%', share_gt_20: '37.2%', interval: '8.59% to 15.85%' });
  assert.deepEqual(pooled.sources.map((s: any) => [s.id, s.n]), [['sealed/v1', 106], ['sealed/v2', 75], ['fresh/2026-12-05', 18],
    ['fresh/2026-12-05-r1', 2], ['fresh/2026-12-06', 41], ['fresh/2026-12-07', 83], ['fresh/2026-12-08', 16], ['fresh/2026-12-08-r3', 165],
    ['fresh/2026-12-09', 235], ['fresh/2026-12-10', 443]]);
});

test('sealed batch rows match the evaluation pack, and each fresh day matches its sealed summary and ledger', async () => {
  const pack = await json('eval/pack_1205/summary.json'), ledger = (await readFile('eval/fresh/ledger.jsonl', 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const seals = await json('eval/fresh/seals.json');
  for (const source of await pooledSources()) {
    const agent = source.rows.map(r => r.agent_market_error_pct), naive = source.rows.map(r => r.naive_market_error_pct);
    if (source.kind === 'batch') {
      const paired = pack.runs[source.id].paired.market;
      assert.equal(source.rows.length, paired.n, source.id);
      assert.equal(median(agent), paired.agent.median, source.id);
      assert.equal(median(naive), paired.naive.median, source.id);
      assert.equal(naive.filter(v => v > 20).length / naive.length, paired.naive.share_gt_20, source.id);
      continue;
    }
    const dir = `eval/fresh/${source.id.slice(6)}`, day = await json(`${dir}/ledger.json`), bytes = await readFile(`${dir}/summary.json`);
    const sealed = JSON.parse(bytes.toString('utf8')).heldout.non_launch.market, digest = createHash('sha256').update(bytes).digest('hex');
    assert.ok(seals.some((s: any) => s.kind === 'run' && s.sha256 === digest && s.signature === day.run_seal), `${source.id} summary is sealed`);
    assert.ok(ledger.some(row => row.day === day.day && row.rule === day.rule && row.summary_sha256 === digest));
    const missing = { 'fresh/2026-12-08-r3': 2, 'fresh/2026-12-09': 5, 'fresh/2026-12-10': 7 };
    assert.equal(sealed.n - source.rows.length, missing[source.id] ?? 0, source.id);
    if (source.rows.length === sealed.n) assert.equal(median(agent), sealed.p50, source.id);
    let comparison = day;
    if (source.id === 'fresh/2026-12-10') {
      assert.equal(day.paired_n, 0);
      comparison = await json(`${dir}/recovery.json`);
      assert.deepEqual(comparison, ledger.find(r => r.day === day.day).recovered_comparison);
      assert.equal(comparison.summary_sha256, digest);
      assert.equal(comparison.paired_sha256, createHash('sha256').update(await readFile(`${dir}/paired.csv`)).digest('hex'));
    }
    assert.equal(source.rows.length, comparison.paired_n);
    assert.equal(Number(median(agent).toFixed(2)), Number(comparison.paired_agent_p50.toFixed(2)));
    assert.equal(Number(median(naive).toFixed(2)), Number(comparison.paired_naive_p50.toFixed(2)));
    for (const r of source.rows) {
      assert.equal(r.agent_market_error_pct, Math.abs(r.agent_price_usd - r.market_truth_usd) / r.market_truth_usd * 100, r.event_id);
      assert.equal(r.naive_market_error_pct, priceError(r.naive_price_usd, r.market_truth_usd), r.event_id);
    }
  }
});

test('fresh extraction keeps scored non-launch rows and refuses misaligned arms', () => {
  const row = (id: string, cause: string, a: number | null, n: number | null) => [
    { wallet: 'w', event: { id, mint: 'm', time: 't', tx_hash: 'x' }, tier: { tier: 'nearest_trades', result_type: 'point', price_usd: 1 }, market: 1, market_trade_count: 4, cause_class: cause, market_error_percent: a },
    { wallet: 'w', event: { id, mint: 'm', time: 't', tx_hash: 'x' }, tier: { tier: 'candle_range', result_type: 'point', price_usd: 2 }, market: 1, cause_class: cause, market_error_percent: n }];
  const pairs = [row('a', 'normal', 0, 100), row('b', 'launch_window', 0, 100), row('c', 'normal', null, 100), row('d', 'normal', 0, null)];
  const rows = extractFresh({ results: { agent: pairs.map(p => p[0]), naive: pairs.map(p => p[1]) } });
  assert.deepEqual(rows.map(r => r.event_id), ['a']);
  assert.equal(rows[0].naive_price_usd, 2);
  assert.throws(() => extractFresh({ results: { agent: [pairs[0][0]], naive: [pairs[1][1]] } }), /Arms differ/);
  assert.throws(() => extractFresh({ results: { agent: [], naive: [pairs[0][1]] } }), /paired/);
});

test('landing, method page and README quote the pooled numbers exactly as computed', async () => {
  const { pooled } = await json(OUTPUT), { agent, naive } = pooled;
  const html = await readFile('web/index.html', 'utf8'), readme = await readFile('README.md', 'utf8');
  assert.equal(pooled.transactions, 1101);
  assert.match(html, new RegExp(`id="headline-number">${agent.display.median} median error</strong> on ${pooled.display_n} matched wallet-event rows across ${pooled.transactions.toLocaleString('en-US')} transactions`));
  assert.ok(html.includes(`data-median="${agent.display.median}" data-share="${agent.display.share_gt_20}"`));
  assert.ok(html.includes(`data-median="${naive.display.median}" data-share="${naive.display.share_gt_20}"`));
  for (const side of [agent, naive]) assert.ok(html.includes(`95% interval ${side.display.interval}`));
  assert.ok(html.includes(`${pooled.display_n} matched wallet-event rows across ${pooled.transactions.toLocaleString('en-US')} transactions from ${pooled.wallets} wallets`));
  // The FAQ counts matched wallet-event rows, the same denominator as the headline, never "trades".
  assert.ok(html.includes(`On the same ${pooled.display_n} matched wallet-event rows the hourly close was ${naive.display.median} off at the median and more than 20% off on ${naive.display.share_gt_20} of them. PriceRoot was ${agent.display.median} off, and more than 20% off on ${agent.over_20} rows.`));
  assert.doesNotMatch(html, /past trades|\d trades\./);
  assert.ok(readme.includes(`**${pooled.display_n} matched wallet-event rows across ${pooled.transactions.toLocaleString('en-US')} transactions, from ${pooled.wallets} wallets**`));
  // The wallet split is recomputed from the committed rows: sealed v1, sealed v2 and fresh wallets never overlap.
  const sources = await pooledSources(), owners = (pick: (id: string) => boolean) => new Set(sources.filter(s => pick(s.id)).flatMap(s => s.rows.map(r => r.wallet)));
  const v1 = owners(id => id === 'sealed/v1').size, v2 = owners(id => id === 'sealed/v2').size, fresh = owners(id => id.startsWith('fresh/')).size;
  assert.deepEqual([v1, v2, fresh, v1 + v2 + fresh], [14, 6, 88, pooled.wallets]);
  const declared = (await json('web/runs/batch.json')).universes.map((u: any) => u.display.wallet_count);
  assert.ok(readme.includes(`(${v1} from the first sealed batch, ${v2} from the second, ${fresh} picked fresh)`));
  assert.match(readme, new RegExp(`predeclared ${declared[0]} wallets\\s+before the run \\(below\\), and ${v1} of them contributed matched rows; the second predeclared ${declared[1]}, and ${v2} contributed`));
  assert.ok(html.includes(`from ${pooled.wallets} wallets: ${v1 + v2} from 2 sealed batches and ${fresh} from 8 fresh-wallet runs`));
  assert.ok(readme.includes(`| Median error | **${agent.display.median}** | ${naive.display.median} |`));
  assert.ok(readme.includes(`| **${agent.display.share_gt_20}** (${agent.over_20} rows) | ${naive.display.share_gt_20} (${naive.over_20} rows) |`));
  assert.ok(readme.includes(`(resampling ${agent.bootstrap_median_95.mint.clusters} tokens) | ${agent.display.interval} | ${naive.display.interval} |`));
  const { renderMethod } = await import('../web/app.js');
  const page = renderMethod(await json('web/runs/batch.json'), 'v1', await json(OUTPUT));
  assert.ok(page.includes(`Every sealed run, pooled row by row`));
  assert.ok(page.includes(`Compare on the same rows`));
  assert.doesNotMatch(page, /pooled trade by trade|Compare on the same trades/);
  // Pooled counts on the method page are rows too: the same denominator as the landing and the MCP held_out_rows field.
  for (const text of [`<dt>Rows compared</dt><dd>${pooled.display_n}</dd>`, `Where the ${pooled.display_n} rows come from`, `The same ${pooled.display_n} matched rows, priced both ways`]) assert.ok(page.includes(text), text);
  assert.doesNotMatch(page, /Trades compared|\d trades come from|\d trades<\/span>/);
  assert.equal((page.match(new RegExp(`data-n="${pooled.n}"`, "g")) || []).length, 4);
});

test('coverage and sensitivity include every fresh run, even the partial December 10 run', async () => {
  const sources = await pooledSources();
  const pack = await json('eval/pack_1205/summary.json');
  const totals = [0, 0, 0, 0, 0, 0, 0];
  for (const source of sources) {
    const f = pack.runs[source.id]?.flow;
    const h = f ? null : (await json(`eval/${source.id}/summary.json`)).heldout;
    const s = h?.non_launch;
    const counts = f
      ? [f.heldout, f.non_launch, f.non_launch_priced, f.non_launch_range, f.non_launch_refused, f.priced_with_market_truth]
      : [h.overall.n, s.n, s.priced, s.range_only, s.refused, s.market.n];
    assert.equal(counts[1], counts[2] + counts[3] + counts[4]);
    counts.push(source.rows.length);
    counts.forEach((v, i) => totals[i] += v);
  }
  assert.deepEqual(totals, [2959, 1846, 1780, 17, 49, 1256, 1184]);
  const all = sources.flatMap(s => s.rows);
  assert.equal(new Set(all.map(r => r.tx_hash)).size, 1101);
  const completed = sources.filter(s => s.id !== 'fresh/2026-12-10').flatMap(s => s.rows);
  assert.equal(completed.length, 741);
  assert.equal(median(completed.map(r => r.agent_market_error_pct)).toFixed(2), '1.84');
  assert.equal(median(completed.map(r => r.naive_market_error_pct)).toFixed(2), '15.64');
});
