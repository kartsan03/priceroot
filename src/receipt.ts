import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { canonicalJson, quoteReceiptSchema, receiptBody, receiptStatus } from '../web/receipt.js';
import { methodVersion } from './method.ts';
import type { Method } from './method.ts';
import type { Cause, Evidence, RecordRow, Tier, Trace } from './types.ts';
import type { quoteVerdict } from './tools/recovery.ts';

export { canonicalJson, quoteReceiptSchema };

type QuoteResult = { mint: string; time: string } & ReturnType<typeof quoteVerdict>;
type EvidenceWindow = { from: string; to: string };
export type MultiplierSchedule = { status: 'read'; time: string } | { status: 'after_query'; time: null };
type MultiplierTiming = MultiplierSchedule | { status: 'not_set' | 'not_read' | 'no_multiplier'; time: null };
type ReceiptBody = {
  receipt_version: 'priceroot.check_quote.receipt.v1';
  method_version: Method;
  issued_at: string;
  question: { mint: string; time: string; quoted_price_usd: number; declared_unit: 'ui' };
  decision: {
    verdict: 'consistent' | 'inconsistent' | 'could_not_determine'; result_type: Tier['result_type']; tier: Tier['tier'];
    price_usd: number | null; band: [number, number] | null; ratio: number | null; tolerance: number; explanation: string | null;
  };
  unit: {
    price_unit: string | null; multiplier: number | null; multiplier_source: string | null;
    multiplier_effective_time: string | null; multiplier_effective_time_status: MultiplierTiming['status'];
  };
  source: { kind: string | null; pools: string[]; trades: string[]; evidence_urls: string[] };
  evidence_cutoff: string | null;
  evidence_window: EvidenceWindow | null;
  refusal: { cause: Cause; reason: string } | null;
};
export type QuoteReceipt = ReceiptBody & { sha256: string };
type Context = {
  now: number; method?: Method; trace?: Trace[]; multiplierSchedule?: MultiplierSchedule; redact?: (value: string) => string;
};
type Verification = { ok: true } | { ok: false; reason: 'shape' | 'hash_mismatch' };

export function receiptSha256(body: unknown): string {
  return createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');
}

const iso = (value: string | number) => new Date(value).toISOString();
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;

function evidenceWindow(tier: Tier, time: string, trace: Trace[]): EvidenceWindow | null {
  const details = tier.details;
  if (tier.tier === 'nearest_trades' && Number.isFinite(details?.half_width_seconds)) {
    const at = Math.floor(Date.parse(time) / 1000) * 1000, half = details!.half_width_seconds * 1000;
    return { from: iso(at - half), to: iso(at + half) };
  }
  if (tier.tier === 'candle_range' && typeof details?.candle_time === 'string') {
    const candle = trace.find(step => step.tool === 'price_at')?.result.closes?.find((row: any) =>
      row.interval === details.interval && row.candle_time * 1000 === Date.parse(details.candle_time));
    if (candle) return { from: iso(details.candle_time), to: iso(candle.closed_at * 1000) };
  }
  return null;
}

export function buildQuoteReceipt(result: QuoteResult, ctx: Context): QuoteReceipt {
  const { tier, quote_source: quoteSource } = result;
  const { trace = [], redact = value => value } = ctx;
  const detail = tier.details;
  const scale = trace.find(step => step.tool === 'scaled_amount_check')?.result;
  const nearest: RecordRow[] = tier.tier === 'nearest_trades'
    ? trace.find(step => step.tool === 'trades_near' && step.input.half === detail?.half_width_seconds)?.result.nearest ?? []
    : [];
  const evidence: Evidence[] = [...tier.evidence, ...(quoteSource?.evidence ?? [])];
  const cutoff = Math.max(...evidence.map(item => Date.parse(item.fetched_at)).filter(Number.isFinite));
  const sorted = (values: unknown[]) => [...new Set(values.filter((value): value is string => typeof value === 'string' && !!value).map(redact))].sort();
  const multiplier = finite(scale?.multiplier ?? detail?.multiplier);
  const timing: MultiplierTiming = scale?.status !== 'ok' ? { status: 'not_read', time: null } :
    multiplier === null ? { status: 'no_multiplier', time: null } : ctx.multiplierSchedule ?? { status: 'not_set', time: null };
  const body: ReceiptBody = {
    receipt_version: 'priceroot.check_quote.receipt.v1',
    method_version: methodVersion(ctx.method),
    issued_at: iso(ctx.now),
    question: { mint: redact(result.mint), time: iso(result.time), quoted_price_usd: result.quoted_price_usd, declared_unit: 'ui' },
    decision: {
      verdict: result.verdict as ReceiptBody['decision']['verdict'], result_type: tier.result_type, tier: tier.tier, price_usd: tier.price_usd,
      band: tier.band ?? null, ratio: finite(result.ratio), tolerance: 0.03,
      explanation: typeof result.explanation === 'string' ? redact(result.explanation) : null,
    },
    unit: {
      price_unit: typeof detail?.price_unit === 'string' ? redact(detail.price_unit) : null,
      multiplier,
      multiplier_source: multiplier !== null && scale?.evidence?.[0]?.url ? redact(scale.evidence[0].url) : null,
      multiplier_effective_time: timing.time,
      multiplier_effective_time_status: timing.status,
    },
    source: {
      kind: quoteSource?.kind ? redact(quoteSource.kind) :
        tier.result_type !== 'refusal' ? tier.tier : tier.cause === 'launch_window' ? 'launch_window' : null,
      pools: sorted([...(detail?.pools ?? []), quoteSource?.pool_address]),
      trades: sorted(nearest.map(row => row.attributes.tx_hash)),
      evidence_urls: sorted([...tier.evidence_urls, ...evidence.map(item => item.url)]),
    },
    // The latest fetched_at of the evidence used.
    evidence_cutoff: Number.isFinite(cutoff) ? iso(cutoff) : null,
    evidence_window: evidenceWindow(tier, result.time, trace),
    refusal: tier.result_type === 'refusal' && tier.cause ? { cause: tier.cause, reason: redact(tier.reason) } : null,
  };
  return { ...body, sha256: receiptSha256(body) };
}

export function verifyReceipt(receipt: unknown): Verification {
  const body = receiptBody(receipt);
  if (!body) return { ok: false, reason: 'shape' };
  const status = receiptStatus(receipt, receiptSha256(body));
  if (status.ok) return { ok: true };
  return { ok: false, reason: status.reason === 'hash_mismatch' ? 'hash_mismatch' : 'shape' };
}

async function verifyFile(file: string) {
  let receipt: unknown;
  try {
    let saved = JSON.parse(await readFile(file, 'utf8'));
    if (saved?.jsonrpc === '2.0') saved = JSON.parse(saved.result.content[0].text);
    receipt = saved?.receipt ?? saved;
  } catch { /* Missing or malformed saved data is a shape mismatch. */ }
  const status = verifyReceipt(receipt);
  if (status.ok) console.log('ok', (receipt as QuoteReceipt).sha256);
  else { console.log('mismatch', status.reason); process.exitCode = 1; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'verify' && process.argv.length === 4) void verifyFile(process.argv[3]);
  else { console.error('Usage: node src/receipt.ts verify <file>'); process.exitCode = 1; }
}
