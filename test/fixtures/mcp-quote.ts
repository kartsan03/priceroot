import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHandler } from '../../api/mcp.ts';
import { createMcpHandler } from '../../src/mcp.ts';
import { FixtureClient } from '../../src/fixtures.ts';

const directory = new URL('./', import.meta.url);
const preset = JSON.parse(await readFile(new URL('../../web/cases/sndk_raw_quote.json', directory), 'utf8'));
export const quoteArgs = { mint: preset.mint, time: preset.time, price_usd: preset.quote.quoted_price_usd };
export const quoteCall = (arguments_ = quoteArgs) => ({
  jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_quote', arguments: arguments_ },
});
export const client = () => {
  const market = new FixtureClient(new URL('live/sndk_raw_quote', directory).pathname);
  const shared = new FixtureClient(directory.pathname);
  const cg = market.cg.bind(market);
  // The case recording shares the coin list with the main fixture pack.
  market.cg = (path, params, ttl) => path === '/coins/list' ? shared.cg(path, params, ttl) : cg(path, params, ttl);
  return market;
};
export const now = () => Date.parse('2026-12-06T22:54:00Z');

export async function httpQuote(handler = createMcpHandler({ client, now })) {
  const request = Object.assign(Readable.from([JSON.stringify(quoteCall())]), { method: 'POST' });
  const reply = { code: 0, text: '', writeHead(code: number) { this.code = code; return this; },
    end(text: string) { this.text = text; } };
  await createHandler(handler)(request as IncomingMessage, reply as unknown as ServerResponse);
  if (reply.code !== 200) throw new Error('Expected HTTP 200');
  return JSON.parse(reply.text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const reply = await httpQuote();
  if (reply.error || reply.result.isError) throw new Error('Recorded check failed');
  if (!JSON.parse(reply.result.content[0].text).receipt) throw new Error('Recorded receipt missing');
  console.log(JSON.stringify(reply, null, 2));
}
