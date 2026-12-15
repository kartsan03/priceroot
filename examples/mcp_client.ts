// A separate bookkeeping agent on the stock MCP TypeScript SDK (Streamable HTTP). It asks the hosted
// check_quote tool about two SNDK quotes, holds $829, books $103.66 and then retries that call:
// the CSV keeps one row.
//   npm install --no-save @modelcontextprotocol/sdk@1.32.2
//   node examples/mcp_client.ts
// PRICEROOT_MCP_URL=http://localhost:3000/mcp targets a local `npm run web` instead.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyReceipt } from '../src/receipt.ts';
import { valuationDecision } from '../web/valuation.js';

const SNDK = { mint: 'SNDKbwMUQvZhnLnxLduradgLHG5KrPuKwpnrkkGRhfH', time: '2026-12-04T17:00:00.000Z' };
type Quote = { mint: string; time: string; price_usd: number };
type ToolResult = { content?: { type: string; text?: string }[]; isError?: boolean };
export type CallTool = (quote: Quote) => Promise<ToolResult>;

// Verify the receipt digest, then apply the same rules as the browser and examples/valuation.ts.
export async function decide(callTool: CallTool, quote: Quote) {
  let receipt: any;
  try {
    const result = await callTool(quote);
    if (result.isError) return { action: 'review', reason: 'tool error' };
    receipt = JSON.parse(result.content?.[0]?.text ?? '').receipt;
  } catch {
    return { action: 'review', reason: 'unavailable or timed out' };
  }
  if (!verifyReceipt(receipt).ok) return { action: 'reject', reason: 'invalid receipt' };
  return { ...valuationDecision(quote, receipt), receipt };
}

// Every call issues a new receipt (new issued_at, new digest), so a retry is matched on mint and second.
const header = 'mint,time,usdPerDisplayUnit,receiptSha256\n';
export function book(directory: string, row: { mint: string; time: string; usdPerDisplayUnit: number; sha256: string }) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row.mint) || !/^[\d:.TZ-]+$/.test(row.time)) throw new Error('Invalid row');
  const file = join(directory, 'valuations.csv');
  mkdirSync(directory, { recursive: true });
  if (!existsSync(file)) writeFileSync(file, header);
  const rows = readFileSync(file, 'utf8').split('\n').slice(1, -1);
  if (rows.some(line => line.startsWith(`${row.mint},${row.time},`))) return { status: 'already booked', rows: rows.length };
  appendFileSync(file, [row.mint, row.time, row.usdPerDisplayUnit, row.sha256].join(',') + '\n', { flush: true });
  return { status: 'booked', rows: rows.length + 1 };
}

export async function run(callTool: CallTool, directory = 'out/mcp-client', log = console.log) {
  let ok = true;
  const steps: [string, Quote][] = [['quote', { ...SNDK, price_usd: 829 }], ['quote', { ...SNDK, price_usd: 103.66 }],
    ['retry', { ...SNDK, price_usd: 103.66 }]];
  for (const [step, quote] of steps) {
    const result: any = await decide(callTool, quote);
    if (result.action === 'accept') {
      const { status, rows } = book(directory, result.row);
      log(`${step} $${quote.price_usd}: accept, ${status} at $${result.row.usdPerDisplayUnit} (${rows} row${rows === 1 ? '' : 's'} in ${directory}/valuations.csv)`);
    } else {
      const ratio = result.receipt?.decision?.ratio;
      log(`${step} $${quote.price_usd}: ${result.action}, ${result.reason}${ratio ? ` (${ratio.toFixed(3)}x the trade price)` : ''}`);
      if (result.action !== 'hold') ok = false;
    }
  }
  return ok;
}

async function main() {
  let sdk: any;
  try {
    sdk = await Promise.all([import('@modelcontextprotocol/sdk/client/index.js'),
      import('@modelcontextprotocol/sdk/client/streamableHttp.js')]);
  } catch {
    throw new Error('install the stock MCP SDK first: npm install --no-save @modelcontextprotocol/sdk@1.32.2');
  }
  const [{ Client }, { StreamableHTTPClientTransport }] = sdk;
  const url = new URL(process.env.PRICEROOT_MCP_URL || 'https://priceroot.cryptobebra.xyz/mcp');
  const client = new Client({ name: 'bookkeeping-agent', version: '1.0.0' });
  try {
    await client.connect(new StreamableHTTPClientTransport(url));
  } catch (error) {
    throw new Error(`no MCP server at ${url.origin}${url.pathname} (${error.code > 0 ? `HTTP ${error.code}` : 'no MCP response'})`);
  }
  try {
    console.log(`Stock MCP client • ${client.getServerVersion()?.title ?? 'server'} at ${url.host} • check_quote`);
    const ok = await run(quote => client.callTool({ name: 'check_quote', arguments: quote }, undefined, { timeout: 30000 }));
    if (!ok) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('MCP client failed:', error.message);
    process.exitCode = 1;
  });
}
