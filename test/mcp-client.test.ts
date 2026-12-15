import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, type CallTool } from '../examples/mcp_client.ts';
import { createMcpHandler } from '../src/mcp.ts';
import { receiptSha256 } from '../src/receipt.ts';
import { client, now, quoteArgs } from './fixtures/mcp-quote.ts';

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'priceroot-mcp-client-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Like the hosted server, each call issues a new receipt with a later issued_at and a new digest.
  let clock = now();
  const handler = createMcpHandler({ client, now: () => (clock += 60_000) });
  const digests: string[] = [];
  const callTool: CallTool = async quote => {
    const reply = await handler({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'check_quote', arguments: quote } });
    digests.push(JSON.parse(reply.result.content[0].text).receipt.sha256);
    return reply.result;
  };
  return { dir, csv: join(dir, 'valuations.csv'), callTool, digests };
}

test('the MCP client holds $829 and books $103.66 once across a retry and a second run', async t => {
  const { dir, csv, callTool, digests } = setup(t);
  const lines: string[] = [];
  assert.equal(await run(callTool, dir, line => lines.push(line)), true);
  assert.equal(await run(callTool, dir, line => lines.push(line)), true);
  assert.match(lines[0], /^quote \$829: hold, inconsistent quote \(7\.997x the trade price\)$/);
  assert.match(lines[1], /^quote \$103\.66: accept, booked at \$103\.657\d+ \(1 row in /);
  assert.match(lines[2], /^retry \$103\.66: accept, already booked .*\(1 row in /);
  assert.match(lines[4], /already booked/);
  assert.equal(new Set(digests).size, 6);
  const rows = readFileSync(csv, 'utf8').split('\n');
  assert.equal(rows[0], 'mint,time,usdPerDisplayUnit,receiptSha256');
  assert.equal(rows.length, 3);
  assert.equal(rows[2], '');
  const [mint, time, price, sha256] = rows[1].split(',');
  assert.deepEqual([mint, time, Number(price).toFixed(2)], [quoteArgs.mint, quoteArgs.time, '103.66']);
  assert.equal(sha256, digests[1]);
});

test('outages, tool errors and changed receipts never book a row', async t => {
  const { dir, csv, callTool } = setup(t);
  const failing: CallTool[] = [
    async () => { throw new Error('offline'); },
    async () => ({ content: [{ type: 'text', text: 'Price tool failed' }], isError: true }),
    async quote => {
      const result = await callTool(quote);
      const body = JSON.parse(result.content[0].text);
      body.receipt.decision.price_usd = 829;
      return { content: [{ type: 'text', text: JSON.stringify(body) }] };
    },
    async quote => {
      const result = await callTool(quote);
      const { sha256, ...receipt } = JSON.parse(result.content[0].text).receipt;
      receipt.source.trades = [];
      return { content: [{ type: 'text', text: JSON.stringify({ receipt: { ...receipt, sha256: receiptSha256(receipt) } }) }] };
    },
  ];
  const expected = [/review, unavailable or timed out/, /review, tool error/, /reject, invalid receipt/, /reject, contradictory point evidence/];
  for (const [i, read] of failing.entries()) {
    const lines: string[] = [];
    assert.equal(await run(read, dir, line => lines.push(line)), false);
    assert.match(lines[1], expected[i]);
  }
  assert.ok(!existsSync(csv));
});
