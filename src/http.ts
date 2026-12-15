import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Evidence } from './types.ts';
import { PUBLIC_RPC } from './recover.ts';

export const CG_BASE = 'https://pro-api.coingecko.com/api/v3';
export class CallCapError extends Error {
  constructor() { super('CoinGecko call cap reached'); }
}
export class NoApiKeyError extends Error {
  constructor() { super('Set COINGECKO_API_KEY'); }
}
export class HttpError extends Error {
  status: number;
  constructor(status: number) { super(`Upstream request failed (HTTP ${status})`); this.status = status; }
}
export class RpcResponseError extends Error {
  constructor() { super('Solana RPC returned an error'); }
}

// Used at every persistence/output boundary. Upstream error bodies are never surfaced.
export function redact(text: string): string {
  const secrets = [process.env.COINGECKO_API_KEY, process.env.SOLANA_RPC_URL?.trim(), process.env.OPENAI_API_KEY];
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join('[redacted]').split(encodeURIComponent(secret)).join('[redacted]');
  }
  return text.replace(/([?&](?:api[_-]?key|key|token|access_token)=)[^&\s"<>]*/gi, '$1[redacted]');
}

function rpcEndpoints(rpcUrl?: string): string[] {
  if (rpcUrl !== undefined) return [rpcUrl];
  const primary = process.env.SOLANA_RPC_URL?.trim() ?? '';
  const url = URL.parse(primary);
  if (url) url.hash = '';
  return url?.protocol === 'https:' && url.href !== `${PUBLIC_RPC}/` ? [primary, PUBLIC_RPC] : [PUBLIC_RPC];
}

function redactRpcPayload(payload: any, endpoints: string[]) {
  const json = JSON.stringify(payload);
  const secrets = endpoints.flatMap(endpoint => {
    const url = URL.parse(endpoint);
    return url ? [endpoint, url.href, url.host, url.hostname, url.username, url.password,
      ...url.pathname.split('/'), ...url.searchParams.values()] : [];
  }).filter(secret => secret.length >= 4 && json.includes(JSON.stringify(secret).slice(1, -1)));
  if (!secrets.length) return payload;
  // Only rewrite JSON strings, including keys, so a credential cannot change the JSON syntax.
  return JSON.parse(json.replace(/"(?:[^"\\]|\\.)*"/g, quoted => {
    let value = JSON.parse(quoted);
    for (const secret of secrets) value = value.replaceAll(secret, '[redacted]');
    return JSON.stringify(value);
  }));
}

type RpcBody = { jsonrpc: '2.0'; id: number; method: string; params: unknown[] };
type RpcOptions = { timeoutMs: number; fetchImpl?: typeof fetch; rpcUrl?: string; acceptJson?: boolean;
  beforeAttempt?: (index: number) => Promise<void>;
  recordAttempt?: (status: number, data: any) => Promise<void> };

export async function postRpc(body: RpcBody, { timeoutMs, fetchImpl = fetch, rpcUrl, acceptJson, beforeAttempt, recordAttempt }: RpcOptions) {
  const endpoints = rpcEndpoints(rpcUrl);
  const request = JSON.stringify(body);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (acceptJson) headers.accept = 'application/json';
  let failure: Error | undefined;
  for (const [index, endpoint] of endpoints.entries()) {
    const hasFallback = index < endpoints.length - 1;
    await beforeAttempt?.(index);
    let response: Response;
    try {
      response = await fetchImpl(endpoint, { method: 'POST', headers, redirect: 'error', body: request,
        signal: AbortSignal.timeout(hasFallback ? Math.min(timeoutMs, 6000) : timeoutMs) });
    } catch {
      failure = new Error('Upstream connection failed');
      await recordAttempt?.(0, null);
      continue;
    }
    if (!response.ok) {
      failure = new HttpError(response.status);
      await recordAttempt?.(response.status, null);
      continue;
    }
    let data: any;
    try { data = await response.json(); } catch {
      failure = new Error('Upstream returned invalid JSON');
      await recordAttempt?.(response.status, null);
      continue;
    }
    if (data?.error) {
      failure = new RpcResponseError();
      await recordAttempt?.(response.status, { error: { message: failure.message } });
      continue;
    }
    const safe = redactRpcPayload(data, endpoints);
    await recordAttempt?.(response.status, safe);
    if (hasFallback && body.method === 'getTransaction' && data?.result === null) continue;
    return safe;
  }
  throw failure;
}

export function cgUrl(path: string, params: Query = {}): string {
  if (!path.startsWith('/') || path.includes('?') || path.includes('..')) throw new Error('Invalid API path');
  const url = new URL(CG_BASE + path);
  for (const [k, v] of Object.entries(params).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    if (/key|token|auth/i.test(k) && k !== 'currency') throw new Error('Credential parameters are forbidden');
    if (v != null) url.searchParams.set(k, String(v));
  }
  return url.toString();
}
export const fixtureKey = (path: string, params: Query = {}) => 'cg GET ' + cgUrl(path, params).slice(CG_BASE.length);

type Options = {
  fetch?: typeof fetch;
  cacheDir?: string;
  recordDir?: string;
  callCap?: number;
  rpcUrl?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export class HttpClient {
  evidence = new Map<string, Evidence>();
  calls = 0;
  retries = 0;
  callCap: number;
  cacheDir: string;
  private rpcUrl?: string;
  private fetcher: typeof fetch;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private recordDir?: string;
  private intervals: { cg: number; rpc: number };
  private lanes = { cg: Promise.resolve(), rpc: Promise.resolve() };
  private last = { cg: -Infinity, rpc: -Infinity };

  constructor(options: Options = {}) {
    this.fetcher = options.fetch ?? fetch;
    this.cacheDir = options.cacheDir ?? 'data/cache';
    this.callCap = options.callCap ?? 400;
    if (!Number.isInteger(this.callCap) || this.callCap < 0) throw new Error('Invalid CoinGecko call cap');
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.recordDir = options.recordDir;
    this.rpcUrl = options.rpcUrl;
    this.intervals = { cg: Number(process.env.CG_MIN_INTERVAL_MS || 250), rpc: Number(process.env.RPC_MIN_INTERVAL_MS || 500) };
    for (const [lane, interval] of Object.entries(this.intervals)) {
      if (!Number.isFinite(interval) || interval < 0) throw new Error(`Invalid ${lane === 'cg' ? 'CG' : 'RPC'}_MIN_INTERVAL_MS`);
    }
  }

  async cg(path: string, params: Query = {}, ttlMs = 3_600_000): Promise<any> {
    const url = cgUrl(path, params);
    return this.request('cg', url, ttlMs, () => this.requestCg(url));
  }

  async rpc(signature: string, method: 'getTransaction' | 'getAccountInfo' = 'getTransaction'): Promise<any> {
    const body: RpcBody = { jsonrpc: '2.0', id: 1, method, params: [signature, { encoding: 'jsonParsed', commitment: 'confirmed',
      ...(method === 'getTransaction' ? { maxSupportedTransactionVersion: 1 } : {}),
    }] };
    // RPC endpoints often have credentials in their path. Only public method/params identify the cache.
    const identity = `solana:${method}:jsonParsed:${method === 'getTransaction' ? 'v1:' : ''}${signature}`;
    return this.request('rpc', identity, 86_400_000, () => postRpc(body, {
      timeoutMs: 30_000, rpcUrl: this.rpcUrl, acceptJson: true, fetchImpl: this.fetcher,
      beforeAttempt: async index => {
        await this.pace('rpc');
        if (index > 0) this.retries++;
      },
      recordAttempt: async (status, data) => {
        const fetchedAt = new Date(this.now()).toISOString();
        await this.record('rpc', identity, status, data, fetchedAt);
        if (status !== 0) this.evidence.set(identity, { url: identity, fetched_at: fetchedAt });
      },
    }));
  }

  private async pace(lane: 'cg' | 'rpc'): Promise<void> {
    const turn = this.lanes[lane].then(async () => {
      const delay = this.last[lane] + this.intervals[lane] - this.now();
      if (delay > 0) await this.sleep(delay);
      this.last[lane] = this.now();
    });
    this.lanes[lane] = turn.catch(() => {});
    await turn;
  }

  private async record(lane: 'cg' | 'rpc', identity: string, status: number, data: any, fetchedAt: string) {
    if (!this.recordDir) return;
    const safe = redact(JSON.stringify(data));
    const file = createHash('sha256').update(safe).digest('hex') + '.json';
    const key = lane === 'cg' ? 'cg GET ' + identity.slice(CG_BASE.length) : 'rpc ' + (identity.startsWith('solana:getAccountInfo:') ? 'getAccountInfo ' + identity.slice('solana:getAccountInfo:jsonParsed:'.length) : 'getTransaction ' + identity.slice('solana:getTransaction:jsonParsed:v1:'.length));
    await mkdir(join(this.recordDir, 'r'), { recursive: true });
    // Unlike the historical development collector, these responses were not sampled.
    await writeFile(join(this.recordDir, 'recording.json'), '{"scope":"full"}\n', { mode: 0o600 });
    await writeFile(join(this.recordDir, 'r', file), safe, { mode: 0o600 });
    await appendFile(join(this.recordDir, 'index.jsonl'), JSON.stringify({ key, file, status, fetched_at: fetchedAt }) + '\n', { mode: 0o600 });
  }

  private async request(lane: 'cg' | 'rpc', identity: string, ttl: number, load: () => Promise<any>): Promise<any> {
    const file = join(this.cacheDir, createHash('sha256').update(identity).digest('hex') + '.json');
    let cached: any;
    try {
      cached = JSON.parse(await readFile(file, 'utf8'));
    } catch { /* Missing, malformed or expired caches are fetched again. */ }
    if (cached && this.now() - cached.savedAt < ttl && cached.savedAt <= this.now()) {
      // Include cache hits so the recording is self-contained even with a warm live cache.
      const data = lane === 'rpc' ? redactRpcPayload(cached.data, rpcEndpoints(this.rpcUrl)) : cached.data;
      await this.record(lane, identity, 200, data, new Date(cached.savedAt).toISOString());
      this.evidence.set(identity, { url: identity, fetched_at: new Date(cached.savedAt).toISOString() });
      return data;
    }
    const data = await load();
    const safe = redact(JSON.stringify(data));
    // A null RPC result can be transient; never persist it.
    if (!(lane === 'rpc' && data.result === null)) {
      await mkdir(this.cacheDir, { recursive: true });
      const temp = file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, `{"savedAt":${this.now()},"data":${safe}}`, { mode: 0o600 });
        await rename(temp, file);
      } finally { await rm(temp, { force: true }); }
    }
    return JSON.parse(safe);
  }

  private async requestCg(url: string): Promise<any> {
    for (let attempt = 0; attempt < 4; attempt++) {
      await this.pace('cg');
      if (this.calls >= this.callCap) throw new CallCapError();
      const key = process.env.COINGECKO_API_KEY;
      if (!key) throw new NoApiKeyError();
      const headers = { accept: 'application/json', 'x-cg-pro-api-key': key };
      this.calls++;
      if (attempt > 0) this.retries++;
      let response: Response;
      try {
        response = await this.fetcher(url, { method: 'GET', headers,
          redirect: 'error', signal: AbortSignal.timeout(30_000) });
      } catch {
        await this.record('cg', url, 0, null, new Date(this.now()).toISOString());
        if (attempt < 3) { await this.sleep(1000 * 2 ** attempt); continue; } // dropped connection or timeout: retry
        throw new Error('Upstream connection failed');
      }
      const fetchedAt = new Date(this.now()).toISOString();
      let data: any, validJson = true;
      const raw = await response.text();
      try { data = JSON.parse(raw); } catch { data = raw; validJson = false; }
      await this.record('cg', url, response.status, data, fetchedAt);
      if ((response.status === 408 || response.status === 429 || response.status >= 500) && attempt < 3) {
        const retry = response.headers.get('retry-after');
        const delay = retry ? (Number.isFinite(Number(retry)) ? Number(retry) * 1000 : Date.parse(retry) - this.now()) : 0;
        await this.sleep(Math.min(30_000, Math.max(1000 * 2 ** attempt, delay || 0)));
        continue;
      }
      this.evidence.set(url, { url, fetched_at: fetchedAt });
      if (!response.ok) throw new HttpError(response.status);
      if (!validJson) throw new Error('Upstream returned invalid JSON');
      return data;
    }
    throw new Error('Request retry limit reached');
  }
}

export type Query = Record<string, string | number | boolean | null | undefined>;
export interface DataClient {
  calls: number;
  retries?: number;
  fixtureMode?: boolean;
  evidence?: Map<string, Evidence>;
  cg(path: string, params?: Query, ttlMs?: number): Promise<any>;
  rpc(signature: string, method?: 'getTransaction' | 'getAccountInfo'): Promise<any>;
}
export function responseEvidence(http: DataClient, path: string, params: Query = {}): Evidence[] {
  const item = http.evidence?.get(cgUrl(path, params));
  return item ? [item] : [];
}
