import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, NATIVE_SOL } from '../src/classify.ts';
import { tx_details } from '../src/tools/wallet.ts';
import { FixtureClient } from '../src/fixtures.ts';
import { fixtureDir, recorded } from './helpers.ts';
import { wallet } from './helpers.ts';

const balance = (mint: string, amount: string, owner = wallet, accountIndex = 1) => ({ mint, owner, accountIndex, uiTokenAmount: { amount, decimals: 6 } });
function tx(pre: any[], post: any[], signed = true, instructions: any[] = [], nativeChange = -5000) {
  return { result: { meta: { err: null, fee: 5000, preTokenBalances: pre, postTokenBalances: post,
    preBalances: [1_000_000_000], postBalances: [1_000_000_000 + nativeChange] }, transaction: { message: {
      accountKeys: [{ pubkey: wallet, signer: signed }], instructions } } } };
}
const parsed = (type: string, info: any) => ({ programId: 'UnknownProgram', parsed: { type, info } });
test('classification uses owner deltas, exact decimals, signer status and native SOL net of fee', () => {
  const data = tx([balance('A', '10000000'), balance('A', '5000', 'Other')], [balance('A', '12000001')]);
  const result = classify(data, wallet);
  assert.equal(result.category, 'claim'); assert.equal(result.wallet_signed, true);
  assert.deepEqual(result.wallet_token_changes, [{ mint: 'A', amount: '2.000001' }]);
  assert.equal(classify(tx([], [balance('A', '100')], false, [], 0), wallet).category, 'unsolicited_receipt');
  const swap = classify(tx([], [balance('A', '100')], true, [], -1_000_005_000), wallet);
  assert.equal(swap.category, 'swap');
  assert.equal(swap.wallet_token_changes.find(b => b.mint === NATIVE_SOL)?.amount, '-1.000000000');
});
test('LP categories require balance structure and mint/burn evidence; labels alone never decide', () => {
  const add = tx([balance('A', '1'), balance('B', '1')], [balance('LP', '2')], true, [parsed('mintTo', { mint: 'LP' })]);
  assert.equal(classify(add, wallet).category, 'lp_add');
  const remove = tx([balance('LP', '2')], [balance('A', '1'), balance('B', '1')], true, [parsed('burn', { mint: 'LP' })]);
  assert.equal(classify(remove, wallet).category, 'lp_remove');
  add.result.transaction.message.instructions = [{ programId: 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK' }];
  const unknown = classify(add, wallet);
  assert.equal(unknown.category, 'unknown'); assert.equal(unknown.programs[0].label, 'Raydium CLMM');
});
test('minting requires a wallet signature; unsigned mint spam stays unsolicited; unknown ids stay unlabeled', () => {
  const data = tx([], [balance('A', '10')], true, [parsed('mintToChecked', { mint: 'A' })]);
  assert.equal(classify(data, wallet).category, 'mint');
  assert.deepEqual(classify(data, wallet).programs, [{ id: 'UnknownProgram' }]);
  data.result.transaction.message.accountKeys[0].signer = false;
  assert.equal(classify(data, wallet).category, 'unsolicited_receipt');
});
test('transfer_in identifies explicit incoming transfers among owned accounts with no net mint change', () => {
  const data = tx([balance('A', '10', wallet, 1)], [balance('A', '10', wallet, 2)], true,
    [parsed('transferChecked', { source: 'Source', destination: 'OwnedDestination' })]);
  data.result.transaction.message.accountKeys.push({ pubkey: 'Source', signer: false }, { pubkey: 'OwnedDestination', signer: false });
  assert.equal(classify(data, wallet).category, 'transfer_in');
});
test('unavailable, errored and failed transactions never invent a category', () => {
  for (const data of [{ result: null }, { error: { code: 429 } }, {}]) {
    assert.equal(classify(data, wallet).status, 'tx_unavailable'); assert.equal(classify(data, wallet).category, 'unknown');
  }
  const failed = tx([], [balance('A', '100')]); failed.result.meta.err = { failed: true } as any;
  assert.equal(classify(failed, wallet).category, 'unknown');
});
test('recorded RPC receipts classify deterministically and ambiguous recorded flows remain unknown', async () => {
  const client = new FixtureClient(fixtureDir);
  const receipt = recorded.find((r: any) => r.event.symbol === 'BTC');
  assert.equal((await tx_details(client, receipt.wallet, receipt.event.tx_hash)).category, 'unsolicited_receipt');
  const missing = recorded.find((r: any) => r.expected_tier === 'exact_trade');
  assert.equal((await tx_details(client, missing.wallet, missing.event.tx_hash)).category, 'unknown');
});
