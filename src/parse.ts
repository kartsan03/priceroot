import { base58Decode } from './seal.ts';

export type ParsedRequest =
  | { kind: 'transaction'; signature: string }
  | { kind: 'mint'; mint: string; ticker?: string }
  | { kind: 'csv'; time: string; ticker: string; amount: string; signature?: string; mint?: string }
  | { kind: 'quote'; ticker?: string; mint?: string; price_usd: number; time: string };
export type ParseResult = { ok: true; request: ParsedRequest } | { ok: false; cause: 'ambiguous_input'; reason: string };
export function address(value: string, bytes = 32): boolean {
  try { return /^[1-9A-HJ-NP-Za-km-z]+$/.test(value) && base58Decode(value).length === bytes; } catch { return false; }
}
const ticker = (s: string) => /^[A-Za-z][A-Za-z0-9._-]{0,24}$/.test(s);
function utc(value: string): string | null {
  const s = value.trim(), input = /^\d{4}-\d{2}-\d{2}$/.test(s) ? s + 'T00:00:00Z' :
    /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(s) ? s.replace(' ', 'T') + (s.length === 16 ? ':00Z' : 'Z') : s;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(input) || !Number.isFinite(Date.parse(input))) return null;
  if (new Date(input.slice(0, 10) + 'T00:00:00Z').toISOString().slice(0, 10) !== input.slice(0, 10)) return null;
  return new Date(input).toISOString();
}
// CSV quoting, including commas and doubled quotes. More than one data row needs a batch request.
function cells(line: string): string[] | null {
  const result: string[] = []; let value = '', quoted = false, closed = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { value += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else value += c;
    } else if (c === ',') { result.push(value.trim()); value = ''; closed = false; }
    else if (c === '"') { if (value.trim() || closed) return null; quoted = true; }
    else { if (closed && c.trim()) return null; value += c; }
  }
  if (quoted) return null;
  return [...result, value.trim()];
}
export function parseInput(text: unknown, now: () => number = Date.now): ParseResult {
  const fail = (reason: string): ParseResult => ({ ok: false, cause: 'ambiguous_input', reason });
  if (typeof text !== 'string' || !text.trim() || text.length > 16_384) return fail('Expected nonempty text of at most 16384 characters');
  const s = text.trim();
  const quote = s.match(/^(\S+)\s+at\s+\$([0-9]+(?:\.[0-9]+)?(?:[eE][+-]?\d+)?)(?:\s+on\s+(.+))?$/i);
  if (quote) {
    const subject = quote[1], time = quote[3] ? utc(quote[3]) : new Date(now()).toISOString(), price = Number(quote[2]);
    if (!address(subject) && !ticker(subject)) return fail('Quote needs a mint or ticker');
    if (!time || !(price > 0) || !Number.isFinite(price)) return fail('Quote needs a positive finite price and valid ISO time');
    return { ok: true, request: { kind: 'quote', ...(address(subject) ? { mint: subject } : { ticker: subject }), price_usd: price, time } };
  }
  if (s.includes(',')) {
    const lines = s.split(/\r?\n/).filter(l => l.trim());
    if (lines.length > 2) return fail('Expected one CSV row, with optional header');
    const row = cells(lines[lines.length - 1]);
    if (!row) return fail('Malformed CSV quoting');
    let date: string, currency: string, amount: string, signature: string | undefined, mint: string | undefined;
    if (lines.length === 2) {
      const header = cells(lines[0]);
      if (!header || header.length !== row.length) return fail('CSV header and row lengths differ');
      const keys = header.map(k => k.toLowerCase().replace(/[^a-z0-9]/g, ''));
      if (new Set(keys).size !== keys.length) return fail('Duplicate CSV columns');
      const get = (...names: string[]) => row[keys.findIndex(k => names.includes(k))] ?? '';
      const received = get('receivedamount'), sent = get('sentamount');
      if (received && sent) return fail('CSV has two asset legs; specify the event mint');
      date = get('date', 'time', 'datetime', 'timestamp');
      currency = get('currency', 'ticker', 'symbol') || get('mint', 'tokenaddress', 'contractaddress') || (received ? get('receivedcurrency') : get('sentcurrency'));
      amount = get('amount') || received || sent;
      signature = get('txhash', 'transactionhash', 'txid', 'signature') || undefined;
      mint = get('mint', 'tokenaddress', 'contractaddress') || undefined;
    } else if (row.length === 3 || row.length === 4 || row.length === 5) [date, currency, amount, signature, mint] = row;
    else if (row.length === 12) {
      // Standard Koinly: Date, Sent Amount/Currency, Received Amount/Currency, Fee..., Label, Description, TxHash.
      if (row[1] && row[3]) return fail('Koinly row has two asset legs; use a header with the event mint');
      date = row[0]; amount = row[3] || row[1]; currency = row[3] ? row[4] : row[2]; signature = row[11] || undefined;
    } else return fail('CSV needs a header or date,currency,amount[,tx hash,mint]');
    const time = utc(date!);
    if (!time) return fail('Invalid CSV date/time');
    if (!ticker(currency!) && !address(currency!)) return fail('CSV currency/ticker is missing or invalid');
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(amount!) || !Number.isFinite(Number(amount)) || Number(amount) === 0) return fail('CSV amount must be finite and nonzero');
    if (signature && !address(signature, 64)) return fail('Invalid transaction signature in CSV');
    if (mint && !address(mint)) return fail('Invalid mint in CSV');
    return { ok: true, request: { kind: 'csv', time, ticker: currency!, amount: amount!, ...(signature ? { signature } : {}), ...(mint ? { mint } : address(currency!) ? { mint: currency! } : {}) } };
  }
  if (address(s, 64)) return { ok: true, request: { kind: 'transaction', signature: s } };
  const pair = s.match(/^(\S+)(?:\s+\+?\s*(\S+))?$/);
  if (pair && address(pair[1]) && (!pair[2] || ticker(pair[2]))) return { ok: true, request: { kind: 'mint', mint: pair[1], ...(pair[2] ? { ticker: pair[2] } : {}) } };
  return fail('Unrecognized or ambiguous input; supply a signature, mint, CSV row, or ticker/mint at $price [on ISO time]');
}
