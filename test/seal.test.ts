import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, verify } from 'node:crypto';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { base58Decode, base58Encode, main, MEMO_PROGRAM, memoText, signMemo, verifySeal } from '../src/seal.ts';
import { json, runCli, temp } from './helpers.ts';

// Public RFC 8032 test vector, never an operational key.
const seed = Buffer.from('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'hex');
const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
const publicKey = createPublicKey(privateKey), payer = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
const digest = 'ab'.repeat(32), memo = memoText('universe', digest);
async function files(dir: string) {
  const keypair = join(dir, 'keypair.json'), file = join(dir, 'universe.json'), ledger = join(dir, 'seals.json');
  await writeFile(keypair, JSON.stringify([...seed, ...payer]), { mode: 0o600 });
  await writeFile(file, '{"public":"universe"}\n');
  return { keypair, file, ledger, args: ['--keypair', keypair, '--file', file, '--kind', 'universe', '--rpc', 'https://rpc.invalid'] };
}
test('base58 known vectors preserve leading zeros, including the system program id', () => {
  for (const [hex, expected] of [['', ''], ['00', '1'], ['000001', '112'], ['61', '2g'], ['626262', 'a3gV'], ['636363', 'aPEr'], ['00'.repeat(32), '1'.repeat(32)]]) {
    assert.equal(base58Encode(Buffer.from(hex, 'hex')), expected); assert.equal(base58Decode(expected).toString('hex'), hex);
  }
  assert.equal(base58Encode(base58Decode(MEMO_PROGRAM)), MEMO_PROGRAM);
  assert.throws(() => base58Decode('0OIl'), /Invalid base58/);
});
test('legacy memo message layout decodes independently and ed25519 signature verifies', () => {
  const blockhash = base58Encode(Buffer.alloc(32, 7)), signed = signMemo(seed, payer, blockhash, memo);
  let offset = 0;
  const take = (n: number) => { const part = signed.message.subarray(offset, offset + n); offset += n; return part; };
  const length = () => { let n = 0, shift = 0, byte: number; do { byte = take(1)[0]; n |= (byte & 127) << shift; shift += 7; } while (byte & 128); return n; };
  assert.deepEqual([...take(3)], [1, 0, 1]); assert.equal(length(), 2);
  assert.deepEqual(take(32), payer); assert.equal(base58Encode(take(32)), MEMO_PROGRAM);
  assert.equal(base58Encode(take(32)), blockhash); assert.equal(length(), 1);
  assert.equal(take(1)[0], 1); assert.equal(length(), 0); assert.equal(take(length()).toString(), memo);
  assert.equal(offset, signed.message.length);
  assert.equal(signed.transaction[0], 1); assert.deepEqual(signed.transaction.subarray(1, 65), signed.signature);
  assert.deepEqual(signed.transaction.subarray(65), signed.message);
  assert.ok(verify(null, signed.message, publicKey, signed.signature));
  assert.equal(verify(null, Buffer.from('wrong message'), publicKey, signed.signature), false);
});
test('seal CLI reports the original and a one-digit change with distinct exit codes', async t => {
  const file = 'eval/predeclared/universe_v1.json';
  const dir = await temp(t);
  const bytes = await readFile(file);
  const verify = (...flags: string[]) => runCli(dir, ['src/seal.ts', 'verify', 'eval/seals.json', file, ...flags]);
  const original = await verify(), changed = await verify('--tamper'), invalid = await verify('--unknown');
  assert.deepEqual([original.status, original.stdout], [0, 'PASS\n']);
  assert.deepEqual([changed.status, changed.stdout], [1, 'TAMPER_DETECTED\n']);
  assert.deepEqual([invalid.status, invalid.stdout], [2, '']);
  assert.deepEqual(await readFile(file), bytes);
});
test('seal dry run makes zero RPC calls and refuses group/other-readable or mismatched keypairs', async t => {
  const dir = await temp(t), f = await files(dir); let calls = 0;
  const preview = await main(f.args, { fetch: async () => { calls++; throw new Error('must never fetch'); } });
  assert.equal(calls, 0); assert.equal(preview.dry_run, true); assert.equal(preview.fee_payer, base58Encode(payer));
  assert.equal(preview.serialized_size, 254);
  assert.equal(preview.memo, memoText('universe', preview.sha256));
  await assert.rejects(readFile(f.ledger), { code: 'ENOENT' });
  assert.ok(!JSON.stringify(preview).includes(seed.toString('hex')));
  await chmod(f.keypair, 0o640); await assert.rejects(main(f.args), /readable only/);
  await chmod(f.keypair, 0o600); await writeFile(f.keypair, JSON.stringify([...seed, ...Buffer.alloc(32)]));
  await assert.rejects(main(f.args), /does not match seed/);
});
test('seal send signs, polls confirmation, and appends only the public ledger record', async t => {
  const dir = await temp(t), f = await files(dir), methods: string[] = []; let signature = '', polls = 0, now = 0;
  const result = await main([...f.args, '--send', '--ledger', f.ledger], { now: () => now, sleep: async ms => { now += ms; }, fetch: async (_url, init) => {
    const request = JSON.parse(String(init?.body)); methods.push(request.method);
    if (request.method === 'getLatestBlockhash') return json({ result: { value: { blockhash: '1'.repeat(32) } } });
    if (request.method === 'sendTransaction') {
      const tx = Buffer.from(request.params[0], 'base64');
      assert.ok(verify(null, tx.subarray(65), publicKey, tx.subarray(1, 65)));
      signature = base58Encode(tx.subarray(1, 65)); return json({ result: signature });
    }
    assert.equal(request.params[0][0], signature);
    return json({ result: { value: [++polls === 1 ? null : { err: null, slot: 123, confirmationStatus: 'confirmed' }] } });
  } });
  assert.deepEqual(methods, ['getLatestBlockhash', 'sendTransaction', 'getSignatureStatuses', 'getSignatureStatuses']);
  assert.equal(result.slot, 123); assert.equal(result.dry_run, false);
  const records = JSON.parse(await readFile(f.ledger, 'utf8'));
  assert.deepEqual(Object.keys(records[0]).sort(), ['kind', 'file', 'sha256', 'memo', 'signature', 'slot', 'confirmed_at', 'fee_payer'].sort());
  assert.equal(records[0].signature, signature);
});
test('seal timeout stops polling at 60 seconds and never records an unconfirmed transaction', async t => {
  const dir = await temp(t), f = await files(dir); let now = 0;
  await assert.rejects(main([...f.args, '--send', '--ledger', f.ledger], { now: () => now, sleep: async ms => { now += ms; }, fetch: async (_url, init) => {
    const r = JSON.parse(String(init?.body));
    return json({ result: r.method === 'getLatestBlockhash' ? { value: { blockhash: '1'.repeat(32) } } :
      r.method === 'sendTransaction' ? base58Encode(Buffer.from(r.params[0], 'base64').subarray(1, 65)) : { value: [null] } });
  } }), /timed out after 60 s/);
  assert.equal(now, 60_000); await assert.rejects(readFile(f.ledger), { code: 'ENOENT' });
});
test('recovery seal uses the exact memo in the signed transaction and ledger', async t => {
  const f = await files(await temp(t));
  const args = f.args.map(arg => arg === 'universe' ? 'recovery' : arg);
  const preview = await main(args);
  const expected = `unpriced:v1:recovery:${preview.sha256}`;
  assert.equal(preview.kind, 'recovery');
  assert.equal(preview.memo, expected);
  for (const kind of ['universe', 'run']) assert.equal(memoText(kind, digest), `unpriced:v1:${kind}:${digest}`);
  const result = await main([...args, '--send', '--ledger', f.ledger], { fetch: async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    if (request.method === 'getLatestBlockhash') return json({ result: { value: { blockhash: '1'.repeat(32) } } });
    if (request.method === 'sendTransaction') {
      const tx = Buffer.from(request.params[0], 'base64');
      assert.equal(tx.subarray(-expected.length).toString(), expected);
      assert.ok(verify(null, tx.subarray(65), publicKey, tx.subarray(1, 65)));
      return json({ result: base58Encode(tx.subarray(1, 65)) });
    }
    return json({ result: { value: [{ err: null, slot: 123, confirmationStatus: 'confirmed' }] } });
  } });
  const [record] = JSON.parse(await readFile(f.ledger, 'utf8'));
  assert.equal(record.kind, 'recovery');
  assert.equal(record.memo, expected);
  assert.equal(record.signature, result.signature);
});
test('verifySeal checks exact memo, successful transaction, and ledger payer for parsed and log forms', () => {
  const ledger = { sha256: digest, kind: 'universe' as const, fee_payer: base58Encode(payer) };
  const tx = { meta: { err: null, logMessages: [] as string[] }, transaction: { message: {
    accountKeys: [{ pubkey: ledger.fee_payer, signer: true }], instructions: [{ programId: MEMO_PROGRAM, parsed: memo }] } } };
  assert.equal(verifySeal(tx, digest, ledger), true); assert.equal(verifySeal({ result: tx }, ledger), true);
  assert.equal(verifySeal(tx, digest), false); assert.equal(verifySeal(tx, 'cd'.repeat(32), ledger), false);
  assert.equal(verifySeal(tx, digest, { ...ledger, fee_payer: '1'.repeat(32) }), false);
  assert.equal(verifySeal({ ...tx, meta: { err: { InstructionError: [0, 'error'] } } }, ledger), false);
  tx.transaction.message.instructions = [];
  tx.meta.logMessages = [`Program ${MEMO_PROGRAM} invoke [1]`, `Program log: Memo (len ${Buffer.byteLength(memo)}): ${JSON.stringify(memo)}`, `Program ${MEMO_PROGRAM} success`];
  assert.equal(verifySeal(tx, ledger), true);
  tx.meta.logMessages[0] = 'Program attacker invoke [1]'; assert.equal(verifySeal(tx, ledger), false);
});
