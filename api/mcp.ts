import type { IncomingMessage, ServerResponse } from 'node:http';
import { callCap, createMcpHandler, dispatch, handleJson, PROTOCOL_VERSIONS, serializeMcpResponse } from '../src/mcp.ts';

// Stateless Streamable HTTP: every POST carries one JSON-RPC message or a batch and gets plain JSON back.
// No session ids and no server-initiated stream, so GET has nothing to open.
export const MAX_BODY = 65_536;
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS, DELETE',
  'access-control-allow-headers': 'Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version',
  'access-control-max-age': '86400',
};
const clientIp = (req: IncomingMessage) => String(req.headers?.['x-forwarded-for'] ?? req.socket?.remoteAddress ?? '').split(',')[0].trim();
const json = (res: ServerResponse, status: number, body: string) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
  res.end(body);
};
export function createHandler(handler = createMcpHandler()) {
  return async (req: IncomingMessage & { body?: any }, res: ServerResponse) => {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS).end(); return; }
    if (req.method === 'DELETE') { res.writeHead(204, { 'access-control-allow-origin': '*' }).end(); return; }
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST, OPTIONS, DELETE', 'access-control-allow-origin': '*' }).end(); return; }
    const version = req.headers?.['mcp-protocol-version'];
    if (typeof version === 'string' && !PROTOCOL_VERSIONS.includes(version)) {
      json(res, 400, JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: `Unsupported MCP-Protocol-Version; use one of ${PROTOCOL_VERSIONS.join(', ')}` } }));
      return;
    }
    let body: any;
    try { body = req.body; } catch { body = '\u0000'; } // Vercel's lazy body parser throws on malformed JSON.
    if (body === undefined) {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk.toString();
        if (Buffer.byteLength(raw) > MAX_BODY) { res.writeHead(413, { 'access-control-allow-origin': '*' }).end(); return; }
      }
      body = raw;
    }
    const context = { budget: { remaining: callCap() }, ip: clientIp(req) };
    const response = typeof body === 'string' || Buffer.isBuffer(body)
      ? await handleJson(String(body), handler, context)
      : await dispatch(body, handler, context);
    // Only notifications or responses: accepted, nothing to return.
    if (response === null) { res.writeHead(202, { 'access-control-allow-origin': '*' }).end(); return; }
    json(res, 200, serializeMcpResponse(response));
  };
}
export default createHandler();
