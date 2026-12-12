import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { open, readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { changeOneDigit, MEMO_PROGRAM, memoText } from '../web/seal.js';
export { MEMO_PROGRAM, memoText, verifySeal } from '../web/seal.js';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58Encode(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let encoded = '';
  while (value > 0n) { encoded = ALPHABET[Number(value % 58n)] + encoded; value /= 58n; }
  let zeros = 0; while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  return '1'.repeat(zeros) + encoded;
}
export function base58Decode(text: string): Buffer {
  let value = 0n;
  for (const char of text) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) throw new Error('Invalid base58');
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (value > 0n) { bytes.push(Number(value % 256n)); value /= 256n; }
  let zeros = 0; while (zeros < text.length && text[zeros] === '1') zeros++;
  return Buffer.concat([Buffer.alloc(zeros), Buffer.from(bytes.reverse())]);
}
export type SealKind = 'universe' | 'run' | 'recovery';
export type SealRecord = { kind: SealKind; file: string; sha256: string; memo: string; signature: string;
  slot: number; confirmed_at: string; fee_payer: string };
function shortvec(value: number): Buffer {
  const bytes: number[] = [];
  do { const byte = value & 0x7f; value >>>= 7; bytes.push(byte | (value ? 0x80 : 0)); } while (value);
  return Buffer.from(bytes);
}
export function memoMessage(feePayer: Uint8Array, blockhash: string, memo: string): Buffer {
  const hash = base58Decode(blockhash), program = base58Decode(MEMO_PROGRAM), data = Buffer.from(memo, 'utf8');
  if (feePayer.length !== 32 || hash.length !== 32) throw new Error('Expected 32-byte payer and blockhash');
  // Legacy header: one signer, no readonly signers, one readonly unsigned (Memo program).
  return Buffer.concat([Buffer.from([1, 0, 1]), shortvec(2), feePayer, program, hash,
    shortvec(1), Buffer.from([1, 0]), shortvec(data.length), data]);
}
export function signMemo(seed: Uint8Array, feePayer: Uint8Array, blockhash: string, memo: string) {
  if (seed.length !== 32) throw new Error('Expected 32-byte seed');
  const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32);
  if (!Buffer.from(feePayer).equals(publicKey)) throw new Error('Keypair public key does not match seed');
  const message = memoMessage(feePayer, blockhash, memo), signature = sign(null, message, privateKey);
  return { message, signature, transaction: Buffer.concat([shortvec(1), signature, message]) };
}
async function readKeypair(file: string): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || (stat.mode & 0o077)) throw new Error('Keypair must be a regular file readable only by its owner (chmod 600)');
    const data = JSON.parse(await handle.readFile('utf8'));
    if (!Array.isArray(data) || data.length !== 64 || data.some(n => !Number.isInteger(n) || n < 0 || n > 255)) throw new Error('Invalid 64-byte keypair');
    return Buffer.from(data);
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Invalid keypair JSON');
    throw error;
  } finally { await handle.close(); }
}
type Dependencies = { fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void> };
export async function main(args = process.argv.slice(2), deps: Dependencies = {}) {
  const { values } = parseArgs({ args, options: { keypair: { type: 'string' }, file: { type: 'string' }, kind: { type: 'string' },
    rpc: { type: 'string' }, send: { type: 'boolean' }, ledger: { type: 'string' } } });
  if (!values.keypair || !values.file || !values.rpc || !['universe', 'run', 'recovery'].includes(values.kind ?? '')) throw new Error('Required: --keypair --file --kind universe|run|recovery --rpc https://...');
  if (new URL(values.rpc).protocol !== 'https:') throw new Error('RPC must use HTTPS');
  if (values.send && !values.ledger) throw new Error('--send requires --ledger');
  const kind = values.kind as SealKind, keypair = await readKeypair(values.keypair);
  const sha256 = createHash('sha256').update(await readFile(values.file)).digest('hex'), memo = memoText(kind, sha256);
  const fee_payer = base58Encode(keypair.subarray(32));
  const preview = { kind, file: values.file, sha256, memo, fee_payer,
    serialized_size: signMemo(keypair.subarray(0, 32), keypair.subarray(32), '1'.repeat(32), memo).transaction.length };
  if (!values.send) return { ...preview, dry_run: true };
  // Validate the ledger before sending so malformed local data cannot lose a successful seal.
  let ledger: SealRecord[] = [];
  try { ledger = JSON.parse(await readFile(values.ledger!, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Cannot read seal ledger'); }
  if (!Array.isArray(ledger)) throw new Error('Seal ledger must be a JSON array');
  const fetcher = deps.fetch ?? fetch, now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const rpc = async (method: string, params: any[], timeout = 30_000) => {
    let response: Response;
    try { response = await fetcher(values.rpc!, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), redirect: 'error', signal: AbortSignal.timeout(timeout) }); }
    catch { throw new Error('Solana RPC connection failed'); }
    if (!response.ok) throw new Error(`Solana RPC HTTP ${response.status}`);
    let data: any;
    try { data = await response.json(); } catch { throw new Error('Invalid Solana RPC response'); }
    if (data.error || !Object.hasOwn(data, 'result')) throw new Error('Solana RPC returned an error');
    return data.result;
  };
  const latest = await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]);
  if (typeof latest?.value?.blockhash !== 'string') throw new Error('Invalid latest blockhash');
  const signed = signMemo(keypair.subarray(0, 32), keypair.subarray(32), latest.value.blockhash, memo);
  const signature = base58Encode(signed.signature);
  const sent = await rpc('sendTransaction', [signed.transaction.toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed' }]);
  if (sent !== signature) throw new Error('RPC returned an unexpected transaction signature');
  const deadline = now() + 60_000;
  while (now() < deadline) {
    const statuses = await rpc('getSignatureStatuses', [[signature], { searchTransactionHistory: true }], Math.max(1, Math.min(30_000, deadline - now())));
    const status = statuses?.value?.[0];
    if (status?.err != null) throw new Error(`Seal transaction failed: ${signature}`);
    if (status?.err === null && ['confirmed', 'finalized'].includes(status.confirmationStatus) && Number.isInteger(status.slot) && status.slot >= 0) {
      const record: SealRecord = { kind, file: values.file, sha256, memo, signature, slot: status.slot,
        confirmed_at: new Date(now()).toISOString(), fee_payer };
      ledger.push(record);
      await writeFile(values.ledger!, JSON.stringify(ledger, null, 2) + '\n', { mode: 0o600 });
      return { ...preview, dry_run: false, ...record };
    }
    await sleep(Math.min(1000, Math.max(0, deadline - now())));
  }
  throw new Error(`Seal confirmation timed out after 60 s: ${signature}`);
}
async function verifyFile(args: string[]) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: { tamper: { type: 'boolean' } } });
  if (positionals.length !== 2) throw new Error('Expected ledger and file');
  const [ledger, file] = positionals;
  const records: SealRecord[] = JSON.parse(await readFile(ledger, 'utf8'));
  const [record, duplicate] = records.filter(record => record.file === file);
  if (!record || duplicate || record.memo !== memoText(record.kind, record.sha256)) throw new Error('Invalid seal record');
  const bytes = await readFile(file);
  const digest = createHash('sha256').update(values.tamper ? changeOneDigit(bytes) : bytes).digest('hex');
  const matches = digest === record.sha256;
  console.log(matches ? 'PASS' : 'TAMPER_DETECTED');
  process.exitCode = matches ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'verify') {
    verifyFile(process.argv.slice(3)).catch(() => {
      console.error('Usage: node src/seal.ts verify <ledger.json> <file as recorded in ledger> [--tamper]');
      process.exitCode = 2;
    });
  } else main().then(result => console.log(JSON.stringify(result, null, 2))).catch(() => {
    // Keypair paths, JSON parser excerpts and RPC URLs can contain secrets.
    console.error('Seal failed; check keypair permissions, arguments, ledger and RPC configuration.'); process.exitCode = 1;
  });
}
