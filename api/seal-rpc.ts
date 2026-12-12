import type { IncomingMessage, ServerResponse } from 'node:http';
import { redact } from '../src/http.ts';

// Read-only relay for the page's seal checks. Some networks get 403 from the public RPC when a browser sends an
// Origin header, so the page asks this function instead. Two methods only, seal-shaped parameters only, and a
// transaction comes back only when the seal account paid for it.
export const SEAL_PAYER = 'EK6yHj9snddYte8WLrd1tcNgvvEfmAopcPtQMowzhRoT';
const signature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const txConfig = { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' };
const same = (a: any, b: Record<string, unknown>) => a && typeof a === 'object' && !Array.isArray(a) &&
  Object.keys(a).length === Object.keys(b).length && Object.entries(b).every(([k, v]) => a[k] === v);

export function sealRequest(message: any): { method: string; params: unknown[] } | null {
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || !Array.isArray(message.params)) return null;
  const [first, config] = message.params;
  if (message.method === 'getTransaction' && message.params.length === 2 && typeof first === 'string' && signature.test(first) && same(config, txConfig))
    return { method: message.method, params: [first, txConfig] };
  if (message.method === 'getSignaturesForAddress' && message.params.length === 2 && first === SEAL_PAYER &&
    Number.isInteger(config?.limit) && config.limit >= 1 && config.limit <= 100 && same(config, { limit: config.limit, commitment: 'confirmed' }))
    return { method: message.method, params: [SEAL_PAYER, { limit: config.limit, commitment: 'confirmed' }] };
  return null;
}
// A transaction is passed on only when its fee payer is the seal account.
export function sealResult(method: string, result: any) {
  if (method !== 'getTransaction' || result == null) return result;
  const payer = result.transaction?.message?.accountKeys?.[0];
  return (typeof payer === 'string' ? payer : payer?.pubkey) === SEAL_PAYER ? result : null;
}

export function createHandler(fetcher: typeof fetch = fetch, upstream = () => process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com') {
  return async (req: IncomingMessage & { body?: any }, res: ServerResponse) => {
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.writeHead(405).end(); return; }
    let body = req.body;
    if (body === undefined) {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk.toString();
        if (Buffer.byteLength(raw) > 4096) { res.writeHead(413).end(); return; }
      }
      body = raw;
    }
    let message: any;
    try { message = typeof body === 'string' ? JSON.parse(body) : body; } catch { message = null; }
    const request = sealRequest(message);
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(redact(JSON.stringify(value)));
    };
    const id = typeof message?.id === 'number' || typeof message?.id === 'string' ? message.id : null;
    if (!request) { send(400, { jsonrpc: '2.0', id, error: { code: -32602, message: 'Only seal reads are relayed' } }); return; }
    try {
      const response = await fetcher(upstream(), { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...request }), signal: AbortSignal.timeout(20_000) });
      const data: any = response.ok ? await response.json() : null;
      if (!data || data.error) { send(502, { jsonrpc: '2.0', id, error: { code: -32000, message: 'RPC unavailable' } }); return; }
      send(200, { jsonrpc: '2.0', id, result: sealResult(request.method, data.result) });
    } catch {
      send(502, { jsonrpc: '2.0', id, error: { code: -32000, message: 'RPC unavailable' } });
    }
  };
}
export default createHandler();
