import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Evidence } from './types.ts';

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

// Used at every persistence/output boundary. Upstream error bodies are never surfaced.
export function redact(text: string): string {
  const secrets = [process.env.COINGECKO_API_KEY, process.env.SOLANA_RPC_URL, process.env.OPENAI_API_KEY];
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join('[redacted]').split(encodeURIComponent(secret)).join('[redacted]');
  }
  return text.replace(/([?&](?:api[_-]?key|key|token|access_token)=)[^&\s"<>]*/gi, '$1[redacted]');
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
    return this.request('cg', url, url, undefined, ttlMs);
  }

  async rpc(signature: string, method: 'getTransaction' | 'getAccountInfo' = 'getTransaction'): Promise<any> {
    const url = this.rpcUrl ?? process.env.SOLANA_RPC_URL;
    if (!url || new URL(url).protocol !== 'https:') throw new Error('Set SOLANA_RPC_URL to an HTTPS RPC endpoint');
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [signature, { encoding: 'jsonParsed', commitment: 'confirmed',
      ...(method === 'getTransaction' ? { maxSupportedTransactionVersion: 1 } : {}),
    }] });
    // RPC endpoints often have credentials in their path. Only public method/params identify the cache.
    return this.request('rpc', url, `solana:${method}:jsonParsed:${method === 'getTransaction' ? 'v1:' : ''}${signature}`, body, 86_400_000);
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

  private async request(lane: 'cg' | 'rpc', url: string, identity: string, body: string | undefined, ttl: number): Promise<any> {
    const file = join(this.cacheDir, createHash('sha256').update(identity).digest('hex') + '.json');
    let cached: any;
    try {
      cached = JSON.parse(await readFile(file, 'utf8'));
    } catch { /* Missing, malformed or expired caches are fetched again. */ }
    if (cached && this.now() - cached.savedAt < ttl && cached.savedAt <= this.now()) {
      // Include cache hits so the recording is self-contained even with a warm live cache.
      await this.record(lane, identity, 200, cached.data, new Date(cached.savedAt).toISOString());
      this.evidence.set(identity, { url: identity, fetched_at: new Date(cached.savedAt).toISOString() });
      return cached.data;
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      await this.pace(lane);
      if (lane === 'cg' && this.calls >= this.callCap) throw new CallCapError();
      const headers: Record<string, string> = { accept: 'application/json' };
      if (lane === 'cg') {
        const key = process.env.COINGECKO_API_KEY;
        if (!key) throw new NoApiKeyError();
        headers['x-cg-pro-api-key'] = key;
        this.calls++;
      } else headers['content-type'] = 'application/json';
      if (attempt > 0) this.retries++;
      let response: Response;
      try {
        response = await this.fetcher(url, { method: body ? 'POST' : 'GET', headers, body,
          redirect: 'error', signal: AbortSignal.timeout(30_000) });
      } catch {
        await this.record(lane, identity, 0, null, new Date(this.now()).toISOString());
        if (attempt < 3) { await this.sleep(1000 * 2 ** attempt); continue; } // dropped connection or timeout: retry
        throw new Error('Upstream connection failed');
      }
      const fetchedAt = new Date(this.now()).toISOString();
      let data: any, validJson = true;
      const raw = await response.text();
      try { data = JSON.parse(raw); } catch { data = raw; validJson = false; }
      await this.record(lane, identity, response.status, data, fetchedAt);
      if ((response.status === 408 || response.status === 429 || response.status >= 500) && attempt < 3) {
        const retry = response.headers.get('retry-after');
        const delay = retry ? (Number.isFinite(Number(retry)) ? Number(retry) * 1000 : Date.parse(retry) - this.now()) : 0;
        await this.sleep(Math.min(30_000, Math.max(1000 * 2 ** attempt, delay || 0)));
        continue;
      }
      this.evidence.set(identity, { url: identity, fetched_at: fetchedAt });
      if (!response.ok) throw new HttpError(response.status);
      if (!validJson) throw new Error('Upstream returned invalid JSON');
      if (lane === 'rpc' && data.error) throw new Error('Solana RPC returned an error');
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
