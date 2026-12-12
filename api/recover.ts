import type { IncomingMessage, ServerResponse } from 'node:http';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ask } from '../src/ask.ts';
import { HttpClient, redact, type DataClient } from '../src/http.ts';
import { envNumber } from '../src/cli.ts';
import { fromAsk, fromCase, parseSignature, PUBLIC_RPC } from '../src/recover.ts';

// POST {text}: one pasted Solana transaction signature (or explorer link) priced by the same engine as /api/ask.
// The server's CoinGecko key prices it live; the transaction itself comes from SOLANA_RPC_URL or the public mainnet RPC.
// A signature that has a packed case in web/cases is replayed from that recording, labelled so, when there is no key
// or when the live attempt fails, is throttled or runs past its shorter time limit.
type Deps = {
  investigate?: typeof ask;
  client?: (callCap?: number) => DataClient;
  live?: () => boolean;
  recorded?: () => Promise<Map<string, any>>;
  now?: () => number;
  perMinute?: number;
  concurrent?: number;
  timeoutMs?: number;
  recordedTimeoutMs?: number;
};

const casesDir = new URL('../web/cases/', import.meta.url);
export async function recordedCases(dir: URL = casesDir) {
  const found = new Map<string, any>();
  for (const name of (await readdir(dir)).filter(n => n.endsWith('.json') && n !== 'index.json')) {
    const record = JSON.parse(await readFile(new URL(name, dir), 'utf8'));
    const parsed = parseSignature(record?.input);
    if (parsed.ok && record.tier) found.set(parsed.signature, record);
  }
  return found;
}
// "KET swap before onchain coverage" -> KET. Display only; the mint stays the identity.
const caseSymbol = (record: any) => /^([A-Z0-9]{2,10})\b/.exec(record?.label ?? '')?.[1] ?? null;

export type RecoverOutcome = { status: number; body: any; headers?: Record<string, string> };
const REPLAYED = 'replayed the verified recorded evidence for this transaction instead.';
// The recovery engine shared by POST /api/recover and the MCP recover_swap tool: live when the server has a CoinGecko
// key, otherwise a packed case replayed from web/cases. callCap lowers the per-recovery CoinGecko budget further.
// Live attempts are bounded: 8 s for a signature with a recorded fallback, 18 s for any other signature.
export function createRecoverer(deps: Deps = {}) {
  const investigate = deps.investigate ?? ask;
  const client = deps.client ?? ((callCap?: number) => new HttpClient({ rpcUrl: process.env.SOLANA_RPC_URL || PUBLIC_RPC,
    callCap: Math.min(envNumber('RECOVER_CALL_CAP', 60), callCap ?? Infinity), cacheDir: process.env.VERCEL ? join(tmpdir(), 'missing-price-cache') : 'data/cache' }));
  const live = deps.live ?? (() => Boolean(process.env.COINGECKO_API_KEY));
  const now = deps.now ?? Date.now, concurrent = deps.concurrent ?? 2;
  const timeoutMs = deps.timeoutMs ?? 18_000, recordedTimeoutMs = deps.recordedTimeoutMs ?? 8_000;
  let recorded: Promise<Map<string, any>> | undefined;
  let running = 0;
  return async (signature: string, callCap?: number): Promise<RecoverOutcome> => {
    // A missing cases folder only disables the fallback; live recovery still runs.
    recorded ??= (deps.recorded ?? recordedCases)().catch(() => new Map());
    const record = (await recorded).get(signature);
    const replay = (note?: string): RecoverOutcome => ({ status: 200, body: fromCase(record, signature, caseSymbol(record), now, note) });
    if (!live()) {
      if (record) return replay();
      return { status: 503, body: { error: 'Live recovery is not configured on this server. Try a sample case, or run it locally with a CoinGecko API key.' } };
    }
    if (running >= concurrent) {
      if (record) return replay(`Live recoveries were busy; ${REPLAYED}`);
      return { status: 429, body: { error: 'Recoveries are busy; retry in a few seconds' }, headers: { 'retry-after': '5' } };
    }
    running++;
    let timer: NodeJS.Timeout | undefined;
    try {
      const http = client(callCap), limit = record ? recordedTimeoutMs : timeoutMs;
      const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), limit); });
      // The transaction is fetched first so a mistyped or unconfirmed signature gets a plain answer; ask() reuses the cached copy.
      const raw = await Promise.race([http.rpc(signature), deadline]);
      if (!raw?.result) {
        if (record) return replay(`Solana RPC did not return the transaction; ${REPLAYED}`);
        return { status: 404, body: { error: 'Transaction not found on Solana mainnet (confirmed commitment)' } };
      }
      const result = await Promise.race([investigate(signature, { http, planner: 'fixed', now }), deadline]);
      if (record && result?.tier?.cause === 'evidence_unavailable') return replay(`Live CoinGecko evidence was unavailable; ${REPLAYED}`);
      return { status: 200, body: fromAsk(result, signature, http.calls, null, now) };
    } catch (error) {
      const late = error instanceof Error && error.message === 'timeout';
      if (record) return replay(late ? `The live Solana RPC and CoinGecko lookup did not finish within ${recordedTimeoutMs / 1000} s; ${REPLAYED}`
        : `The live Solana RPC or CoinGecko request failed; ${REPLAYED}`);
      return { status: late ? 504 : 502, body: { error: late ? 'Recovery took too long; retry in a minute' : 'Recovery failed; retry, or try a sample case' } };
    } finally { clearTimeout(timer); running--; }
  };
}

export function createHandler(deps: Deps = {}) {
  const recover = createRecoverer(deps);
  const now = deps.now ?? Date.now, perMinute = deps.perMinute ?? 6;
  const hits = new Map<string, number[]>();
  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(redact(JSON.stringify(body)));
  };
  return async (req: IncomingMessage & { body?: any }, res: ServerResponse) => {
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.writeHead(405).end(); return; }
    const forwarded = req.headers?.['x-forwarded-for'];
    const ip = (typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '') || req.socket?.remoteAddress || 'unknown';
    const t = now(), recent = (hits.get(ip) ?? []).filter(at => t - at < 60_000);
    if (recent.length >= perMinute) { hits.set(ip, recent); send(res, 429, { error: 'Too many recoveries from this address; wait a minute' }, { 'retry-after': '60' }); return; }
    hits.set(ip, [...recent, t]);
    if (hits.size > 5_000) for (const [key, times] of hits) if (!times.some(at => t - at < 60_000)) hits.delete(key);
    let body = req.body;
    try {
      if (body === undefined) {
        let raw = '';
        for await (const chunk of req) { raw += chunk.toString(); if (Buffer.byteLength(raw) > 4096) throw new RangeError('Request too large'); }
        body = JSON.parse(raw);
      } else if (typeof body === 'string') body = JSON.parse(body);
    } catch (error) { send(res, error instanceof RangeError ? 413 : 400, { error: error instanceof RangeError ? error.message : 'Invalid JSON request' }); return; }
    const parsed = parseSignature(body?.text);
    if (!parsed.ok) { send(res, 400, { error: parsed.error }); return; }
    const out = await recover(parsed.signature);
    send(res, out.status, out.body, out.headers);
  };
}
export default createHandler();
