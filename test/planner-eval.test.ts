import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { main as versionedBatch } from '../src/batch.ts';
import { main as evaluate } from '../src/eval.ts';
import { fakeModel } from './fake-model.ts';
import { temp, recording } from './helpers.ts';

const fixtures = recording;
test('all recorded wallets: batch and held-out comparisons have zero differences for shuffled and skipping models', async t => {
  const dir = await temp(t), fixtureSummary = JSON.parse(await readFile(join(fixtures, 'summary.json'), 'utf8'));
  const universe = JSON.parse(await readFile('eval/predeclared/universe_v1.json', 'utf8'));
  universe.wallets = Object.keys(fixtureSummary.wallets).map(wallet => ({ wallet }));
  // 47/68 rows on the complete five-wallet recording; the committed subset covers fewer wallets.
  const [investigations, heldout] = universe.wallets.length === 5 ? [47, 68] : [14, 26];
  universe.window = { from: '2026-11-04', to: '2026-12-04' };
  const universeFile = join(dir, 'universe.json'); await writeFile(universeFile, JSON.stringify(universe));
  for (const mode of ['shuffle', 'skip'] as const) {
    const out = join(dir, mode);
    const report = await batch(['--universe', universeFile, '--fixtures', fixtures, '--out', out, '--compare-planners'], { model: fakeModel(mode) });
    assert.equal(report.complete, true, JSON.stringify(report.wallets.map(w => w.errors)));
    assert.equal(report.investigation_comparison!.rows, investigations); assert.equal(report.heldout_comparison!.rows, heldout);
    for (const name of ['investigation_comparison', 'heldout_comparison', 'planner_comparison'] as const) {
      const comparison = report[name]!;
      assert.ok(comparison.rows > 0); assert.equal(comparison.decision_differences, 0, `${mode}/${name}`);
      assert.equal(comparison.llm.events, comparison.rows); assert.ok(comparison.llm.total_tokens > 0);
      assert.ok(comparison.llm.validator_added_checks.total > 0); assert.ok(comparison.llm.coingecko_calls.mean! >= comparison.fixed.coingecko_calls.mean!);
    }
    assert.match(await readFile(join(out, 'summary.md'), 'utf8'), /CG p90/);
    t.diagnostic(`${mode}: investigations=${report.investigation_comparison!.rows}, heldout=${report.heldout_comparison!.rows}, differences=${report.planner_comparison!.decision_differences}, metrics=${JSON.stringify(report.planner_comparison!.llm)}`);
    const w = JSON.parse(await readFile(join(out, 'wallets', universe.wallets[0].wallet + '.json'), 'utf8'));
    assert.ok(w.llm_run.rows.every((r: any) => r.model.exchanges.length <= 7));
    // No model exchange contains a raw trade page.
    assert.ok(w.llm_run.rows.every((r: any) => !JSON.stringify(r.model.exchanges).includes('raw_rows')));
    const evaluated = await evaluate(['--wallets', universe.wallets.map((w: any) => w.wallet).join(','), '--from', universe.window.from,
      '--to', universe.window.to, '--fixtures', fixtures, '--out', join(dir, mode + '-eval'), '--planner', 'llm', '--compare-planners'], { model: fakeModel(mode) });
    assert.equal(evaluated.planner_comparison!.rows, report.heldout_comparison!.rows);
    assert.equal(evaluated.planner_comparison!.decision_differences, 0);
    t.diagnostic(`eval ${mode}: rows=${evaluated.planner_comparison!.rows}, differences=${evaluated.planner_comparison!.decision_differences}`);
  }
});
test('eval CLI entry writes both metrics formats with a fake model and llm as primary planner', async t => {
  const dir = await temp(t), wallet = '2dDscGyYPQbpvopF4QiZMpaNGrj9TJBiKH5bFULri828';
  const report = await evaluate(['--wallet', wallet, '--from', '2026-11-04', '--to', '2026-12-04', '--fixtures', fixtures,
    '--out', dir, '--planner', 'llm', '--compare-planners'], { model: fakeModel('skip') });
  assert.equal(report.planner_comparison!.decision_differences, 0);
  assert.equal(report.wallets[0].results[0].model.exchanges.length, 1);
  assert.match(await readFile(join(dir, 'eval.md'), 'utf8'), /Tokens total/);
  assert.ok(JSON.parse(await readFile(join(dir, 'eval.json'), 'utf8')).planner_comparison);
});

function batch(args: string[], deps?: Parameters<typeof versionedBatch>[1]) { return versionedBatch([...args, '--method', 'v1'], deps); }
