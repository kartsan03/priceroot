// Offline replay using the real MCP handler with recorded market responses.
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

export async function evaluate(request: Request, read = replay, timeoutMs = 5000) {
  let timer: ReturnType<typeof setTimeout>;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out')), timeoutMs);
    });
    const receipt = await Promise.race([read(request), timeout]);
    if (!verifyReceipt(receipt).ok) return { action: 'reject', reason: 'invalid receipt' };
    const { question, decision, unit, sha256 } = receipt;
    if (question.mint !== request.mint || Date.parse(question.time) !== Date.parse(request.time)
        || question.quoted_price_usd !== request.price_usd || question.declared_unit !== 'ui') {
      return { action: 'reject', reason: 'different request' };
    }
    if (decision.verdict === 'inconsistent') return { action: 'hold', reason: 'inconsistent quote' };
    if (decision.result_type !== 'point' || decision.verdict !== 'consistent' || unit.price_unit !== 'UI'
        || !(decision.price_usd > 0) || !(request.price_usd > 0)) {
      return { action: 'review', reason: receipt.refusal?.cause ?? decision.result_type };
    }
    return { action: 'accept', row: { mint: question.mint, time: question.time, usdPerDisplayUnit: decision.price_usd, sha256 } };
  } catch {
    return { action: 'review', reason: 'unavailable or timed out' };
  } finally {
    clearTimeout(timer);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('Offline SNDK replay • recorded market data • dry run');
  const rows = [];
  for (const request of [quoteArgs, { ...quoteArgs, price_usd: 103.66 },
      { ...quoteArgs, time: '2026-04-30T23:59:59Z' }]) {
    const result = await evaluate(request);
    if (result.row) rows.push(result.row);
    console.log(request.time, '$' + request.price_usd, result.action, result.reason ?? 'verified point');
  }
  console.log('Valuation rows:', JSON.stringify(rows, null, 2));
}
