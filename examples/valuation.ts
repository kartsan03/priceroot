// Defaults to the offline MCP handler. Use --live to check the same historical quotes over HTTPS.
import { valuationDecision } from '../web/valuation.js';
import { pathToFileURL } from 'node:url';
import { createMcpHandler } from '../src/mcp.ts';
import { verifyReceipt, type QuoteReceipt } from '../src/receipt.ts';
import { client, now, quoteArgs, quoteCall } from '../test/fixtures/mcp-quote.ts';

const handler = createMcpHandler({ client, now });
type Request = typeof quoteArgs;
export async function replay(request: Request): Promise<QuoteReceipt> {
  const response = await handler(quoteCall(request));
  if (!response.result || response.result.isError) throw new Error('Quote unavailable');
  return JSON.parse(response.result.content[0].text).receipt;
}

export async function liveQuote(request: Request, send = fetch): Promise<QuoteReceipt> {
  const call = quoteCall(request);
  const response = await send('https://priceroot.cryptobebra.xyz/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(call), signal: AbortSignal.timeout(30000), redirect: 'error',
  });
  if (!response.ok) throw new Error('Quote unavailable');
  const reply = await response.json();
  if (reply.jsonrpc !== '2.0' || reply.id !== call.id || reply.error || reply.result?.isError)
    throw new Error('Invalid tool response');
  return JSON.parse(reply.result.content[0].text).receipt;
}

export async function evaluate(request: Request, read = replay, timeoutMs = 5000) {
  let timer: ReturnType<typeof setTimeout>;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out')), timeoutMs);
    });
    const receipt = await Promise.race([read(request), timeout]);
    if (!verifyReceipt(receipt).ok) return { action: 'reject', reason: 'invalid receipt' };
    return valuationDecision(request, receipt);
  } catch {
    return { action: 'review', reason: 'unavailable or timed out' };
  } finally {
    clearTimeout(timer);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const live = process.argv.includes('--live');
  console.log(live ? 'Live MCP • historical SNDK queries • dry run' : 'Offline SNDK replay • recorded market data • dry run');
  const rows = [];
  for (const request of [quoteArgs, { ...quoteArgs, price_usd: 103.66 },
      { ...quoteArgs, time: '2026-04-30T23:59:59Z' }]) {
    const result = live ? await evaluate(request, liveQuote, 31000) : await evaluate(request);
    if (result.reason === 'unavailable or timed out' || result.action === 'reject') process.exitCode = 1;
    if (result.row) rows.push(result.row);
    console.log(request.time, '$' + request.price_usd, result.action, result.reason ?? 'verified point');
  }
  console.log('Valuation rows:', JSON.stringify(rows, null, 2));
}
