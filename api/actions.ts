import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { base58Decode, memoMessage } from '../src/seal.ts';

// Solana Action (Blink) that lets any wallet co-sign a sealed PriceRoot pack: the wallet signs a Memo transaction
// carrying the pack's SHA-256. The server only assembles the unsigned transaction; it holds no key and sends nothing.
export const ACTION_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids',
  'Access-Control-Expose-Headers': 'X-Action-Version, X-Blockchain-Ids',
  'X-Action-Version': '2.4',
  'X-Blockchain-Ids': 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
};
export const ACTIONS_RULES = { rules: [{ pathPattern: '/api/actions/**', apiPath: '/api/actions/**' }] };
export const attestMemo = (sha256: string) => `priceroot:v1:attest:${sha256}`;

type Pack = { day: string; sha256: string; wallets: number; priced: number; refused: number; signature: string };
// Every daily pack the site ships, newest first; only these digests can be attested.
export async function sealedPacks(file: URL = new URL('../web/runs/daily.json', import.meta.url)): Promise<Pack[]> {
  const days = JSON.parse(await readFile(file, 'utf8'));
  return days.filter((d: any) => /^[0-9a-f]{64}$/.test(d?.seal?.sha256 ?? '')).map((d: any) => ({
    day: d.day, sha256: d.seal.sha256, signature: d.seal.signature, wallets: d.wallets?.length ?? 0,
    priced: (d.wallets ?? []).reduce((n: number, w: any) => n + (w.priced ?? 0), 0),
    refused: (d.wallets ?? []).reduce((n: number, w: any) => n + (w.refused ?? 0), 0),
  })).sort((a: Pack, b: Pack) => b.day.localeCompare(a.day));
}

const shortvec = (n: number) => { const out = []; do { let b = n & 0x7f; n >>= 7; if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); };
// One empty signature slot for the wallet, then the legacy Memo message.
export function unsignedMemoTransaction(account: string, blockhash: string, memo: string) {
  return Buffer.concat([shortvec(1), Buffer.alloc(64), memoMessage(base58Decode(account), blockhash, memo)]).toString('base64');
}
export function walletKey(value: unknown): string | null {
  if (typeof value !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return null;
  try { return base58Decode(value).length === 32 ? value : null; } catch { return null; }
}

const host = /^[a-z0-9.-]+(?::\d{1,5})?$/i;
function origin(req: IncomingMessage) {
  const forwardedHost = String(req.headers?.['x-forwarded-host'] ?? '').split(',')[0].trim(), raw = forwardedHost || String(req.headers?.host ?? '');
  const name = host.test(raw) ? raw : 'localhost';
  const proto = String(req.headers?.['x-forwarded-proto'] ?? '').split(',')[0].trim();
  return `${proto === 'http' || proto === 'https' ? proto : /^(localhost|127\.0\.0\.1)(:|$)/.test(name) ? 'http' : 'https'}://${name}`;
}

type Deps = { packs?: () => Promise<Pack[]>; fetcher?: typeof fetch; upstream?: () => string; perMinute?: number; now?: () => number };
export function createHandler(deps: Deps = {}) {
  const packs = deps.packs ?? (() => sealedPacks()), fetcher = deps.fetcher ?? fetch, now = deps.now ?? Date.now, perMinute = deps.perMinute ?? 20;
  const upstream = deps.upstream ?? (() => process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com');
  const hits = new Map<string, number[]>();
  const send = (res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => {
    res.writeHead(status, { ...ACTION_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };
  async function blockhash() {
    const response = await fetcher(upstream(), { method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestBlockhash', params: [{ commitment: 'confirmed' }] }), signal: AbortSignal.timeout(10_000) });
    const hash = (await response.json())?.result?.value?.blockhash;
    if (!response.ok || typeof hash !== 'string') throw new Error('No blockhash');
    return hash;
  }
  return async (req: IncomingMessage & { body?: any }, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'OPTIONS') { send(res, 200, undefined); return; }
    if (url.pathname === '/actions.json') {
      if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, { message: 'Use GET' }, { Allow: 'GET, OPTIONS' }); return; }
      send(res, 200, ACTIONS_RULES); return;
    }
    const all = await packs(), wanted = url.searchParams.get('sha256');
    const pack = wanted ? all.find(p => p.sha256 === wanted.toLowerCase()) : all[0];
    if (!pack) { send(res, wanted ? 404 : 503, { message: wanted ? 'That digest is not a sealed PriceRoot pack' : 'No sealed pack is published yet' }); return; }
    const href = `/api/actions/seal?sha256=${pack.sha256}`, base = origin(req);
    if (req.method === 'GET' || req.method === 'HEAD') {
      send(res, 200, {
        type: 'action', icon: `${base}/action-icon.png`, label: 'Co-sign this PriceRoot pack',
        title: `PriceRoot · sealed daily proof ${pack.day}`,
        description: `PriceRoot daily proof: ${pack.wallets} wallets, ${pack.priced} prices recovered, ${pack.refused} refusals with a reason. SHA-256 ${pack.sha256.slice(0, 12)}… was sealed on Solana by the run. Sign a Memo with your wallet after Verify on Solana shows match to put your own attestation of the same digest on-chain. Price data: CoinGecko and GeckoTerminal.`,
        links: { actions: [{ type: 'transaction', label: 'Co-sign pack digest', href }] },
      });
      return;
    }
    if (req.method !== 'POST') { send(res, 405, { message: 'Use GET or POST' }, { Allow: 'GET, POST, OPTIONS' }); return; }
    const ip = String(req.headers?.['x-forwarded-for'] ?? '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
    const t = now(), recent = (hits.get(ip) ?? []).filter(at => t - at < 60_000);
    if (recent.length >= perMinute) { send(res, 429, { message: 'Too many requests; wait a minute' }, { 'Retry-After': '60' }); return; }
    hits.set(ip, [...recent, t]);
    let body = req.body;
    try {
      if (body === undefined) {
        let raw = '';
        for await (const chunk of req) { raw += chunk.toString(); if (Buffer.byteLength(raw) > 2048) throw new RangeError('Request too large'); }
        body = JSON.parse(raw || '{}');
      } else if (typeof body === 'string') body = JSON.parse(body);
    } catch (error) { send(res, error instanceof RangeError ? 413 : 400, { message: error instanceof RangeError ? error.message : 'Invalid JSON request' }); return; }
    const account = walletKey(body?.account);
    if (!account) { send(res, 400, { message: 'Expected account: a base58 Solana public key' }); return; }
    try {
      const memo = attestMemo(pack.sha256);
      send(res, 200, { type: 'transaction', transaction: unsignedMemoTransaction(account, await blockhash(), memo),
        message: `Signing writes "${memo.slice(0, 31)}…" to Solana mainnet from your wallet (Memo program, network fee only).` });
    } catch { send(res, 502, { message: 'Solana RPC did not return a blockhash; retry' }); }
  };
}
export default createHandler();
