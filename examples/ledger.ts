// Small local valuation journal. Recheck the original evidence before trusting a saved price.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson, verifyReceipt, type QuoteReceipt } from '../src/receipt.ts';
import { valuationDecision } from '../web/valuation.js';

type Request = { mint: string; time: string; price_usd: number };

function entry(request: Request, receipt: QuoteReceipt) {
  if (!verifyReceipt(receipt).ok) throw new Error('Invalid receipt');
  const { action, row } = valuationDecision(request, receipt);
  if (action !== 'accept' || !row) throw new Error('Valuation not accepted');
  // Only base58 addresses and validated ISO times may enter the unquoted CSV.
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row.mint)) throw new Error('Invalid mint');
  return { request: { mint: request.mint, time: request.time, price_usd: request.price_usd }, receipt, row };
}

const header = 'mint,time,usdPerDisplayUnit,sha256\n';
function csv({ row }: ReturnType<typeof entry>) {
  return [row.mint, row.time, row.usdPerDisplayUnit, row.sha256].join(',') + '\n';
}

export function verifyLedger(directory: string, expected?: string) {
  const data = readFileSync(join(directory, 'ledger.jsonl'), 'utf8');
  if (!data || !data.endsWith('\n')) throw new Error('Empty or incomplete ledger');
  const ids = new Set<string>();
  let exportText = header;
  for (const line of data.slice(0, -1).split('\n')) {
    const { request, receipt } = JSON.parse(line);
    const saved = entry(request, receipt);
    if (canonicalJson(saved) !== line) throw new Error('Ledger entry mismatch');
    if (ids.has(receipt.sha256)) throw new Error('Duplicate receipt');
    ids.add(receipt.sha256);
    exportText += csv(saved);
  }
  if (readFileSync(join(directory, 'valuations.csv'), 'utf8') !== exportText) throw new Error('CSV mismatch');
  const sha256 = createHash('sha256').update(data).digest('hex');
  if (expected !== undefined && expected !== sha256) throw new Error('Ledger SHA-256 mismatch');
  return { ids, sha256 };
}

export function post(directory: string, request: Request, receipt: QuoteReceipt) {
  const accepted = entry(request, receipt);
  mkdirSync(directory, { recursive: true });
  const lock = join(directory, '.writer');
  mkdirSync(lock); // Exclusive across processes, including the first write.
  try {
    const ledger = join(directory, 'ledger.jsonl');
    const output = join(directory, 'valuations.csv');
    const fresh = !existsSync(ledger) && !existsSync(output);
    if (!fresh && verifyLedger(directory).ids.has(receipt.sha256)) return 'already recorded';
    appendFileSync(ledger, canonicalJson(accepted) + '\n', { flush: true });
    appendFileSync(output, (fresh ? header : '') + csv(accepted), { flush: true });
    verifyLedger(directory);
    return 'recorded';
  } finally {
    rmdirSync(lock);
  }
}
