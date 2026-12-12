const version = 'priceroot.check_quote.receipt.v1';
const string = { type: 'string' };
const number = { type: 'number' };
const timestamp = { type: 'string', format: 'date-time' };
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const choices = (...values) => ({ type: 'string', enum: values });
const array = items => ({ type: 'array', items });
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const sha256 = { type: 'string', pattern: '^[0-9a-f]{64}$' };

export const quoteReceiptSchema = object({
  receipt_version: { type: 'string', const: version },
  method_version: choices('v1', 'v2'),
  issued_at: timestamp,
  question: object({ mint: string, time: timestamp, quoted_price_usd: number, declared_unit: { type: 'string', const: 'ui' } }),
  decision: object({
    verdict: choices('consistent', 'inconsistent', 'could_not_determine'),
    result_type: choices('point', 'range', 'refusal'),
    tier: choices('exact_trade', 'counter_leg', 'nearest_trades', 'candle_range', 'could_not_determine'),
    price_usd: nullable(number),
    band: nullable({ ...array(number), minItems: 2, maxItems: 2 }),
    ratio: nullable(number),
    tolerance: number,
    explanation: nullable(string),
  }),
  unit: object({
    price_unit: nullable(string), multiplier: nullable(number),
    multiplier_source: nullable(string), multiplier_effective_time: nullable(timestamp),
    multiplier_effective_time_status: choices('read', 'not_set', 'after_query', 'not_read', 'no_multiplier'),
  }),
  source: object({ kind: nullable(string), pools: array(string), trades: array(string), evidence_urls: array(string) }),
  evidence_cutoff: nullable(timestamp),
  evidence_window: nullable(object({ from: timestamp, to: timestamp })),
  refusal: nullable(object({
    cause: choices('pre_coverage', 'not_indexed', 'launch_window', 'pool_not_in_index', 'suspect_pool', 'no_market',
      'thin_evidence', 'evidence_unavailable', 'pool_list_incomplete', 'scaled_amount', 'ambiguous_input',
      'unit_unresolved', 'scaled_unit_ambiguous'),
    reason: string,
  })),
  sha256,
});

// Sort object keys at every depth by UTF-16 code unit order.
// Keep array order and write undefined array entries as null.
// Omit undefined object members and reject non-finite numbers.
// Write strings and finite numbers exactly as JSON.stringify does.
// Emit no whitespace outside strings and hash the UTF-8 bytes.
export function canonicalJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + Array.from(value, item => canonicalJson(item === undefined ? null : item)).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().filter(key => value[key] !== undefined)
      .map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  throw new TypeError('Expected JSON data with finite numbers');
}

function matches(value, schema, strict) {
  if (schema.anyOf) return schema.anyOf.some(option => matches(value, option, strict));
  switch (schema.type) {
    case 'null': return value === null;
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'string':
      return typeof value === 'string' &&
        (!schema.pattern || new RegExp(schema.pattern).test(value)) &&
        (!schema.format || /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) &&
          new Date(value).toISOString() === value) &&
        (!strict || (!schema.const || value === schema.const) && (!schema.enum || schema.enum.includes(value)));
    case 'array':
      return Array.isArray(value) && value.length >= (schema.minItems ?? 0) && value.length <= (schema.maxItems ?? Infinity) &&
        Array.from(value).every(item => matches(item, schema.items, strict));
    case 'object':
      return !!value && typeof value === 'object' && !Array.isArray(value) &&
        Object.keys(value).length === schema.required.length &&
        schema.required.every(key => Object.hasOwn(value, key) && matches(value[key], schema.properties[key], strict));
    default: return false;
  }
}

export function receiptBody(receipt) {
  if (receipt?.receipt_version !== version || !matches(receipt, quoteReceiptSchema, false)) return null;
  const { sha256, ...body } = receipt;
  return body;
}

export function receiptStatus(receipt, digest) {
  // An edit to a string enum changes the digest even when the new value is outside the enum.
  if (receipt.sha256 !== digest) return { ok: false, reason: 'hash_mismatch' };
  return matches(receipt, quoteReceiptSchema, true) ? { ok: true } : { ok: false, reason: 'shape' };
}

export async function verifyReceipt(receipt) {
  const body = receiptBody(receipt);
  if (!body) return { ok: false, reason: 'shape' };
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(body)));
  return receiptStatus(receipt, Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''));
}
