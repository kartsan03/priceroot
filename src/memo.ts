import type { Tier } from './types.ts';

const numberText = '[+-]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?(?:[eE][+-]?\\d+)?';
const dateText = '\\d{4}-\\d{2}-\\d{2}(?:[T ]\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:\\d{2})?)?';
const tokens = new RegExp(`${dateText}|\\b\\d{2}:\\d{2}(?::\\d{2})?\\b|${numberText}`, 'g');
export function memoNumbers(text: string): string[] { return text.match(tokens) ?? []; }
function numeric(text: string) { return Number(text.replaceAll(',', '').replace(/%$/, '')); }
export function roundedMatch(display: string, value: number): boolean {
  const clean = display.replaceAll(',', ''), n = numeric(clean);
  if (!Number.isFinite(n) || !Number.isFinite(value)) return false;
  if (n === value) return true;
  const [mantissa, exponent = '0'] = clean.toLowerCase().split('e');
  const precision = (mantissa.split('.')[1]?.length ?? 0) - Number(exponent);
  const quantum = 10 ** -precision;
  return Number.isFinite(quantum) && quantum > 0 && Math.abs(Math.round(value / quantum) * quantum - n) < quantum * 1e-8;
}
function dateMatch(display: string, source: string): boolean {
  const normalize = (s: string) => s.includes('T') || s.includes(' ') ? new Date(/Z$|[+-]\d\d:\d\d$/.test(s) ? s : s + 'Z').toISOString() : s;
  try {
    const d = normalize(display), s = normalize(source);
    return s.startsWith(d.replace(/Z$/, ''));
  } catch { return false; }
}
function evidenceNumbers(value: unknown, numbers: number[], dates: string[], key = '') {
  if (/url|address|mint|symbol|^id$|hash|program/i.test(key)) return;
  if (typeof value === 'number' && Number.isFinite(value)) {
    numbers.push(value); if (key === 'confidence') numbers.push(value * 100);
  } else if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}(?:[T ].*)?$/.test(value)) {
      dates.push(value); numbers.push(Date.parse(value) / 1000);
      const time = value.match(/\d{2}:\d{2}(?::\d{2})?/)?.[0]; if (time) dates.push(time);
    } else if (new RegExp(`^${numberText}$`).test(value)) numbers.push(numeric(value));
    else if (key === 'reason' || key === 'failed_checks') {
      for (const token of memoNumbers(value)) {
        if (token.includes(':') || /^\d{4}-/.test(token)) dates.push(token); else numbers.push(numeric(token));
      }
    }
  } else if (Array.isArray(value)) value.forEach(v => evidenceNumbers(v, numbers, dates, key));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) evidenceNumbers(v, numbers, dates, k);
}

// A small, explicit grammar makes outcome validation deterministic. Unsupported prose uses the existing template.
// Each fact sentence is bound to its own field: a number that exists elsewhere in the evidence (another pool's price,
// a reserve, another trade's time) does not satisfy it. Amount and event time bind to the event when it is given.
export function factBinding(sentence: string, tier: Tier, subject?: { time?: string; amount?: string }): string | null {
  const d: any = tier.details ?? {}, n = `(${numberText})`;
  let m = sentence.match(new RegExp(`^Observed ${n} trades within ${n} seconds\\.$`));
  if (m) return Number.isFinite(d.count) && roundedMatch(m[1], d.count) &&
    [d.max_offset_seconds, d.half_width_seconds].some(v => Number.isFinite(v) && roundedMatch(m![2], v)) ? null : 'trade count or seconds not this estimate';
  if ((m = sentence.match(new RegExp(`^Spread: ${n}\\.$`)))) return Number.isFinite(d.spread) && roundedMatch(m[1], d.spread) ? null : 'spread not this estimate';
  if ((m = sentence.match(new RegExp(`^Confidence: ${n}%\\.$`)))) return Number.isFinite(tier.confidence) && roundedMatch(m[1], tier.confidence * 100) ? null : 'confidence not this estimate';
  if ((m = sentence.match(new RegExp(`^Amount: ${n}\\.$`)))) return subject?.amount == null || roundedMatch(m[1], numeric(subject.amount)) ? null : 'amount not this event';
  if ((m = sentence.match(new RegExp(`^Event time: (${dateText})\\.$`)))) return subject?.time == null || dateMatch(m[1], subject.time) ? null : 'time not this event';
  return 'unsupported memo wording';
}

export function guardMemo(memo: string, evidence: unknown, tier: Tier, subject?: { time?: string; amount?: string }): { memo: string; replaced: boolean; reason?: string } {
  const reject = (reason: string) => ({ memo: tier.reason, replaced: true, reason });
  if (tier.context.includes('scaled_amount')) return reject('scaled amount explanation required');
  const sentences = memo.trim().split(/(?<=[.!?])\s+/).filter(Boolean);
  if (!memo.trim() || sentences.length > 3 || memo.length > 1200) return reject('memo must contain one to three sentences');
  const numbers: number[] = [], dates: string[] = [];
  evidenceNumbers(evidence, numbers, dates); evidenceNumbers(tier, numbers, dates); if (subject) evidenceNumbers(subject, numbers, dates);
  for (const token of memoNumbers(memo)) {
    const isDate = /^\d{4}-/.test(token) || token.includes(':');
    if (isDate ? !dates.some(d => dateMatch(token, d)) : !numbers.some(n => roundedMatch(token, n))) return reject(`unsupported number: ${token}`);
  }
  const first = sentences[0]; let agrees = false;
  const point = first.match(new RegExp(`^Priced at \\$(${numberText}) via (exact_trade|counter_leg|nearest_trades)\\.$`));
  const range = first.match(new RegExp(`^Range \\$(${numberText}) to \\$(${numberText}) \\(mid \\$(${numberText})\\) via candle_range\\.$`));
  const refusal = first.match(/^Could not determine: ([a-z_]+)\.$/);
  if (point) agrees = tier.result_type === 'point' && tier.tier === point[2] && numeric(point[1]) > 0 && roundedMatch(point[1], tier.price_usd!);
  if (range) agrees = tier.result_type === 'range' && Boolean(tier.band) && roundedMatch(range[1], tier.band![0]) &&
    roundedMatch(range[2], tier.band![1]) && roundedMatch(range[3], tier.mid_usd!);
  if (refusal) agrees = tier.result_type === 'refusal' && tier.cause === refusal[1];
  if (!agrees) return reject('outcome differs or cannot be verified');
  for (const sentence of sentences.slice(1)) {
    const wrong = factBinding(sentence, tier, subject);
    if (wrong) return reject(wrong);
  }
  return { memo: memo.trim(), replaced: false };
}
