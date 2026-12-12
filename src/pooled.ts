// Pooled held-out benchmark across every sealed run: rows where PriceRoot and the hourly close both gave a point price
// and the market price at the second is known. Recomputed from committed per-row records only; medians are never averaged.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { readRows, parseCsv, csv, errorStats, bootstrap, type PackRow } from './evalpack.ts';

const root = new URL('../', import.meta.url).pathname;
export const OUTPUT = 'web/runs/eval_pooled.json';
export const freshColumns = ['wallet','mint','event_id','tx_hash','event_time','cause_class','agent_tier','agent_result_type',
  'agent_price_usd','naive_price_usd','market_truth_usd','market_trade_count','agent_market_error_pct','naive_market_error_pct'];
const numeric = new Set(freshColumns.filter(k => /_usd$|_pct$|_count$/.test(k)));
// The same rule as the evaluation pack's paired comparison.
export const matched = (r: PackRow) => r.cause_class !== 'launch_window' && r.agent_result_type === 'point' &&
  r.agent_price_usd > 0 && r.naive_price_usd > 0 && r.market_truth_usd > 0 &&
  Number.isFinite(r.agent_market_error_pct) && Number.isFinite(r.naive_market_error_pct);

// One fresh day: keep the scored non-launch rows of the naive baseline output (agent and naive arms in the same order).
export function extractFresh(baseline: any): PackRow[] {
  const { agent, naive } = baseline?.results ?? {};
  if (!Array.isArray(agent) || !Array.isArray(naive) || agent.length !== naive.length) throw new Error('Expected paired agent and naive results');
  const rows: PackRow[] = [];
  agent.forEach((a: any, i: number) => {
    const n = naive[i];
    if (a.event.id !== n.event.id || a.wallet !== n.wallet || a.market !== n.market) throw new Error(`Arms differ at row ${i}`);
    if (a.cause_class === 'launch_window' || a.market_error_percent == null || n.market_error_percent == null) return;
    rows.push({ wallet: a.wallet, mint: a.event.mint, event_id: a.event.id, tx_hash: a.event.tx_hash ?? '', event_time: a.event.time,
      cause_class: a.cause_class, agent_tier: a.tier.tier, agent_result_type: a.tier.result_type, agent_price_usd: a.tier.price_usd,
      naive_price_usd: n.tier.price_usd, market_truth_usd: a.market, market_trade_count: a.market_trade_count,
      agent_market_error_pct: a.market_error_percent, naive_market_error_pct: n.market_error_percent });
  });
  return rows;
}
async function readFresh(file: string) {
  return parseCsv(await readFile(file, 'utf8')).map(r => {
    for (const k of freshColumns) if (!(k in r)) throw new Error(`Missing column ${k} in ${file}`);
    for (const k of numeric) (r as any)[k] = r[k] === '' ? null : Number(r[k]);
    return r as PackRow;
  });
}
const jsonl = (text: string) => text.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export async function pooledSources(dir = root) {
  const pack = await readRows(join(dir, 'eval/pack_1205/rows.csv'));
  const batch = JSON.parse(await readFile(join(dir, 'web/runs/batch.json'), 'utf8'));
  const ledger = jsonl(await readFile(join(dir, 'eval/fresh/ledger.jsonl'), 'utf8'));
  const sources: { id: string; label: string; kind: string; day?: string; run_seal: string; summary_sha256?: string; rows: PackRow[] }[] = [];
  for (const universe of ['v1', 'v2']) {
    const u = batch.universes.find((x: any) => x.id === universe);
    sources.push({ id: `sealed/${universe}`, label: `Sealed batch ${universe} · ${u.label.toLowerCase()}`, kind: 'batch',
      run_seal: u.seals.find((s: any) => s.label === 'Sealed run').signature,
      rows: pack.filter(r => r.run === 'sealed' && r.universe === universe && matched(r)) });
  }
  const days = (await readdir(join(dir, 'eval/fresh'), { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort();
  for (const name of days) {
    const day = JSON.parse(await readFile(join(dir, 'eval/fresh', name, 'ledger.json'), 'utf8'));
    const entry = ledger.find(row => row.day === day.day && row.rule === day.rule);
    const summary = await readFile(join(dir, 'eval/fresh', name, 'summary.json'));
    if (!entry || entry.summary_sha256 !== sha256(summary)) throw new Error(`Fresh day ${name} does not match its sealed summary`);
    sources.push({ id: `fresh/${name}`, label: `Fresh wallets ${day.day} · ${day.rule.replace(/^fresh-/, 'rule ')}`, kind: 'fresh', day: day.day,
      run_seal: entry.run_seal, summary_sha256: entry.summary_sha256,
      rows: (await readFresh(join(dir, 'eval/fresh', name, 'paired.csv'))).filter(matched) });
  }
  return sources;
}

const count = (n: number) => n.toLocaleString('en-US');
const pct = (value: number, digits: number) => `${value.toFixed(digits)}%`;
function arm(rows: PackRow[], field: string) {
  const stats = errorStats(rows.map(r => r[field])), interval = bootstrap(rows, field, 'mint');
  return { ...stats, over_20: rows.filter(r => r[field] > 20).length, bootstrap_median_95: { mint: interval },
    display: { median: pct(stats.median!, field.startsWith('agent') ? 2 : 1), share_gt_20: pct(stats.share_gt_20! * 100, field.startsWith('agent') ? 2 : 1),
      interval: `${pct(interval.low!, 2)} to ${pct(interval.high!, 2)}` } };
}
export async function pooledSummary(dir = root) {
  const sources = await pooledSources(dir), rows = sources.flatMap(s => s.rows);
  const events = new Set(rows.map(r => `${r.wallet}|${r.event_id}`));
  if (events.size !== rows.length) throw new Error('A held-out row appears twice');
  const n = rows.length;
  return {
    version: 1,
    basis: 'Held-out rows from every sealed run where PriceRoot and the hourly close both gave a point price and the market price at that second is known (median of other wallets’ trades within ±2 s, the wallet’s own transaction left out). Launch-second rows are excluded. Medians are computed over the pooled rows, never averaged across runs.',
    pooled: { n, display_n: count(n), transactions: new Set(rows.map(r => `${r.tx_hash}|${r.mint}`)).size, wallets: new Set(rows.map(r => r.wallet)).size,
      agent: arm(rows, 'agent_market_error_pct'), naive: arm(rows, 'naive_market_error_pct') },
    sources: sources.map(({ rows: own, ...s }) => {
      const a = errorStats(own.map(r => r.agent_market_error_pct)), b = errorStats(own.map(r => r.naive_market_error_pct));
      return { ...s, n: own.length, agent_median: a.median, naive_median: b.median, agent_over_20: own.filter(r => r.agent_market_error_pct > 20).length,
        naive_over_20: own.filter(r => r.naive_market_error_pct > 20).length,
        display: { n: count(own.length), agent_median: a.median == null ? '—' : pct(a.median, 2), naive_median: b.median == null ? '—' : pct(b.median, 2) } };
    }),
  };
}

export async function main(args = process.argv.slice(2)) {
  const { values: v } = parseArgs({ args, options: { extract: { type: 'string' }, out: { type: 'string' }, write: { type: 'boolean' }, check: { type: 'boolean' } } });
  if (v.extract) {
    if (!v.out) throw new Error('Set --out <eval/fresh/day/paired.csv>');
    const rows = extractFresh(JSON.parse(await readFile(v.extract, 'utf8')));
    await writeFile(v.out, csv(rows, freshColumns));
    return { rows: rows.length };
  }
  const summary = await pooledSummary(), file = join(root, OUTPUT);
  if (v.write) { await writeFile(file, JSON.stringify(summary, null, 2) + '\n'); return summary.pooled; }
  if (!isDeepStrictEqual(JSON.parse(await readFile(file, 'utf8')), summary)) throw new Error(`${OUTPUT} differs from the committed rows`);
  return summary.pooled;
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then((result: any) => console.log(result.agent ? `Pooled benchmark ${process.argv.includes('--write') ? 'written' : 'verified'}: ${result.display_n} rows, PriceRoot ${result.agent.display.median} vs hourly close ${result.naive.display.median}.` : `Extracted ${result.rows} paired rows.`))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
