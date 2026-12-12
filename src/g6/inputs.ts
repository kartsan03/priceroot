import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { parseInput } from '../parse.ts';
import { hash, jsonl, lines, save } from './common.ts';
import type { Input, Split } from './common.ts';

export const SEED = 'g6-fixed-planner-2026-12-05';
export const KINDS = ['transaction', 'csv_mint', 'csv_ticker', 'quote_mint_consistent', 'quote_mint_high', 'quote_mint_low', 'quote_ticker'];
const refusals = new Set(['not_indexed', 'launch_window', 'thin_evidence', 'pre_coverage']);
export function buildInputs(rows: any[], seed = SEED) {
  const symbols = new Map<string, Set<string>>();
  for (const r of rows) {
    const symbol = String(r.event.symbol).toLowerCase();
    if (!symbols.has(symbol)) symbols.set(symbol, new Set());
    symbols.get(symbol)!.add(r.event.mint);
  }
  const inputs: Input[] = [], seen = new Set<string>();
  let duplicateRows = 0;
  for (const r of [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), 'en'))) {
    const e = r.event, identity = JSON.stringify([r.wallet, e.id, e.mint, e.time, e.amount, r.batch_price_usd]);
    if (seen.has(identity)) { duplicateRows++; continue; } seen.add(identity);
    const rank = hash(seed + identity), p = r.batch_price_usd;
    const variants: Record<string, string> = {
      transaction: `  ${e.tx_hash}  `, csv_mint: `"${e.time}",${e.mint},${e.amount}`,
      csv_ticker: `date,ticker,amount\n${e.time},${e.symbol},${e.amount}`,
    };
    if (typeof p === 'number' && p > 0 && Number.isFinite(p)) Object.assign(variants, {
      quote_mint_consistent: `${e.mint} at $${p} on ${e.time}`, quote_mint_high: `${e.mint} at $${p * 3} on ${e.time}`,
      quote_mint_low: `${e.mint} at $${p / 3} on ${e.time}`, quote_ticker: `${e.symbol} at $${p} on ${e.time}`,
    });
    let eligible = KINDS.filter(k => {
      const parsed = parseInput(variants[k]);
      return parsed.ok && parsed.request.kind === (k.startsWith('quote_') ? 'quote' : k.startsWith('csv_') ? 'csv' : 'transaction') &&
        (!k.endsWith('ticker') || !('mint' in parsed.request));
    });
    // Ambiguous symbols exercise identity resolution rather than revealing their mint in the paste.
    const ambiguous = symbols.get(String(e.symbol).toLowerCase())!.size > 1;
    if (ambiguous && eligible.some(k => k.endsWith('ticker'))) eligible = eligible.filter(k =>
      parseInt(rank.slice(8, 10), 16) % 4 === 0 ? k.endsWith('ticker') : !k.endsWith('ticker'));
    if (!eligible.length) throw new Error(`No parseable variant for ${e.id}`);
    const kind = eligible[parseInt(rank.slice(0, 8), 16) % eligible.length];
    inputs.push({ id: 'g6_' + hash(identity).slice(0, 24), wallet: r.wallet, mint: e.mint, kind, text: variants[kind],
      hard: refusals.has(r.batch_cause) || ambiguous && kind.endsWith('ticker'), row_id: e.id });
  }
  inputs.sort((a, b) => a.id.localeCompare(b.id));
  if (new Set(inputs.map(i => i.id)).size !== inputs.length) throw new Error('Duplicate input id');
  // Shared mints connect almost all wallets. Hold out wallets, then embargo their mints from train.
  // Search a fixed set of hash-ranked wallet subsets for ~12%, preferring retention.
  const wallets = [...new Set(inputs.map(i => i.wallet))].sort();
  let best: { score: number; train: Input[]; heldout: Input[]; excluded: Input[] } | undefined;
  for (let trial = 0; trial < 512; trial++) {
    const ordered = wallets.map(w => ({ w, rank: hash(`${seed}:${trial}:${w}`) })).sort((a, b) => a.rank.localeCompare(b.rank));
    for (const count of [Math.max(1, Math.round(wallets.length * .12)), Math.max(1, Math.floor(wallets.length * .12))]) {
      const heldWallets = new Set(ordered.slice(0, count).map(x => x.w)), heldout = inputs.filter(i => heldWallets.has(i.wallet));
      const heldMints = new Set(heldout.map(i => i.mint)), rest = inputs.filter(i => !heldWallets.has(i.wallet));
      const train = rest.filter(i => !heldMints.has(i.mint)), excluded = rest.filter(i => heldMints.has(i.mint));
      if (!train.length || !heldout.length) continue;
      const fraction = heldout.length / (train.length + heldout.length);
      const missing = KINDS.filter(k => !train.some(i => i.kind === k) || !heldout.some(i => i.kind === k)).length;
      const score = missing * 10 + Math.abs(fraction - .12) + excluded.length / inputs.length * .1;
      if (!best || score < best.score) best = { score, train, heldout, excluded };
    }
  }
  if (!best) throw new Error('Cannot create a disjoint split');
  const split: Split = { seed, train: best.train.map(i => i.id), heldout: best.heldout.map(i => i.id), excluded: best.excluded.map(i => i.id) };
  return { inputs, split, duplicateRows };
}
export async function main(args = process.argv.slice(2)) {
  const { values: v } = parseArgs({ args, options: { rows: { type: 'string' }, out: { type: 'string' }, seed: { type: 'string' } } });
  if (!v.rows || !v.out) throw new Error('Required: --rows rows.jsonl --out <dir>');
  const { inputs, split, duplicateRows } = buildInputs(await jsonl(v.rows), v.seed);
  const splitText = JSON.stringify(split, null, 2) + '\n';
  await save(join(v.out, 'inputs.jsonl'), lines(inputs)); await save(join(v.out, 'split.json'), splitText);
  const counts = Object.fromEntries(['train', 'heldout', 'excluded'].map(side => {
    const ids = new Set(split[side as 'train']); const selected = inputs.filter(i => ids.has(i.id));
    return [side, { total: selected.length, hard: selected.filter(i => i.hard).length,
      kinds: Object.fromEntries(KINDS.map(k => [k, selected.filter(i => i.kind === k).length])) }];
  }));
  const report = { inputs: inputs.length, duplicate_rows: duplicateRows, counts, split_sha256: hash(splitText), rows_sha256: hash(await readFile(v.rows, 'utf8')) };
  await save(join(v.out, 'manifest.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then(r => console.log(JSON.stringify(r, null, 2))).catch(e => { console.error(e.message); process.exitCode = 1; });
