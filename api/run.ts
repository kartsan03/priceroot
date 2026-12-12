import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { methodVersion } from '../src/method.ts';
import { run, validateOptions } from '../src/run.ts';
import type { RunOptions } from '../src/run.ts';
import { buildOutputs } from '../src/outputs.ts';
import { HttpClient, redact } from '../src/http.ts';
import { envNumber } from '../src/cli.ts';
import { demo } from '../src/demo.ts';
import { OpenAIModel, requestBudget } from '../src/llm.ts';

let busy = false;
// A fresh cost budget per request, as in /api/ask: the module-wide budget stays for CLI jobs only.
export const walletModel = (key: string, model: string) => new OpenAIModel({ key, model, budget: requestBudget() });

// Vercel-style Node function. All external API access happens on this side of the response stream.
export default async function handler(req: IncomingMessage & { body?: any }, res: ServerResponse) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.writeHead(405).end(); return; }
  if (busy) { res.writeHead(429).end('A run is already active.'); return; }
  busy = true;
  const ownKey = typeof req.headers?.['x-openai-key'] === 'string' ? req.headers['x-openai-key'] : '';
  const progress = (line: Record<string, unknown>) => {
    let text = redact(JSON.stringify(line));
    if (ownKey) text = text.split(ownKey).join('[redacted]').split(encodeURIComponent(ownKey)).join('[redacted]');
    if (!res.destroyed) res.write(text + '\n');
  };
  try {
    let body = req.body;
    if (body === undefined) {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk.toString();
        if (Buffer.byteLength(raw) > 16_384) throw new Error('Request too large');
      }
      body = JSON.parse(raw);
    } else if (typeof body === 'string') body = JSON.parse(body);
    const options: RunOptions = { wallet: body.wallet, from: body.from, to: body.to,
      method: methodVersion(body.method), maxEvents: Number(body.maxEvents ?? 50) };
    if (body.demo !== true) validateOptions(options);
    if (ownKey && body.demo !== true && (typeof body.model !== 'string' || !body.model.trim())) throw new Error('Set model in the request when using x-openai-key');
    const model = ownKey && body.demo !== true ? walletModel(ownKey, body.model) : undefined;
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    progress({ type: 'start', synthetic: body.demo === true });
    const result = body.demo === true ? await demo(progress) : await run(options, {
      ...(model ? { planner: 'llm', model } : {}),
      http: new HttpClient({ callCap: envNumber('COINGECKO_CALL_CAP', 400), cacheDir: process.env.VERCEL ? join(tmpdir(), 'missing-price-cache') : 'data/cache' }), progress,
    });
    progress({ type: 'complete', summary: result.summary, files: buildOutputs(result) });
  } catch (error) {
    // Upstream error bodies never cross the server boundary.
    const safe = error instanceof SyntaxError ? 'Invalid JSON request' : error instanceof Error && /^(Enter |Use valid |--from |max-events |Invalid |Set |Request too large)/.test(error.message) ? error.message : 'Run failed; check server configuration or retry.';
    if (!res.headersSent) res.writeHead(400, { 'content-type': 'application/x-ndjson; charset=utf-8' });
    progress({ type: 'error', message: safe });
  } finally { busy = false; res.end(); }
}
