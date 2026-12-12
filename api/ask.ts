import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ask } from '../src/ask.ts';
import { HttpClient, redact } from '../src/http.ts';
import { PROVIDERS, assertPublicModelUrl, localBaseUrl, ownModel, requestBudget } from '../src/llm.ts';
import { envNumber } from '../src/cli.ts';

// Like /api/run, only request-supplied model settings enable the model (x-model-key, or the older x-openai-key for
// OpenAI; a local OpenAI-compatible server may need no key). Never borrow the server's model key.
export function createHandler(investigate = ask, hosted = Boolean(process.env.VERCEL)) {
  return async (req: IncomingMessage & { body?: any }, res: ServerResponse) => {
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.writeHead(405).end(); return; }
    const header = (name: string) => typeof req.headers?.[name] === 'string' ? req.headers[name] as string : '';
    const ownKey = header('x-model-key') || header('x-openai-key'), legacy = !header('x-model-key') && Boolean(ownKey);
    const safe = (value: any) => {
      let text = redact(JSON.stringify(value));
      if (ownKey) text = text.split(ownKey).join('[redacted]').split(encodeURIComponent(ownKey)).join('[redacted]');
      return text;
    };
    try {
      let body = req.body;
      if (body === undefined) {
        let raw = '';
        for await (const chunk of req) { raw += chunk.toString(); if (Buffer.byteLength(raw) > 16_384) throw new Error('Request too large'); }
        body = JSON.parse(raw);
      } else if (typeof body === 'string') body = JSON.parse(body);
      if (!body || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 16_384) throw new Error('Expected text');
      if (body.planner !== undefined && !['fixed', 'llm'].includes(body.planner)) throw new Error('Use planner fixed or llm');
      const provider = body.provider ?? 'openai', local = provider === 'local';
      if (!PROVIDERS.includes(provider)) throw new Error('Use provider openai, anthropic, gemini or local');
      if (body.planner === 'llm' && !ownKey && !local) throw new Error('Set x-model-key (or x-openai-key) for planner llm');
      if ((ownKey || local) && (typeof body.model !== 'string' || !body.model.trim())) throw new Error(legacy ? 'Set model when using x-openai-key' : 'Set model when using your own model key');
      let model;
      if ((ownKey || local) && body.planner !== 'fixed') {
        const baseUrl = local ? localBaseUrl(body.base_url) : undefined;
        if (baseUrl && hosted) await assertPublicModelUrl(baseUrl);
        // A fresh cost budget per request: a reused instance never carries one caller's spent cap into the next request.
        model = ownModel({ provider, key: ownKey, model: body.model, baseUrl, budget: requestBudget() });
      }
      const result = await investigate(body.text, { ...(model ? { planner: 'llm', model } : { planner: 'fixed' }),
        http: new HttpClient({ callCap: envNumber('COINGECKO_CALL_CAP', 400), cacheDir: process.env.VERCEL ? join(tmpdir(), 'missing-price-cache') : 'data/cache' }) });
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(safe(result));
    } catch (error) {
      const message = error instanceof SyntaxError ? 'Invalid JSON request' : error instanceof Error && /^(Expected |Use planner |Use provider |Set |Request too large)/.test(error.message) ? error.message : 'Investigation failed; check server configuration or retry.';
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(safe({ error: message }));
    }
  };
}
export default createHandler();
