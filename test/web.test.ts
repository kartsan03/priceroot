import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import handler from '../api/run.ts';
import { env, wallet } from './helpers.ts';
import { HttpClient, HttpError } from '../src/http.ts';
import { transfer } from './helpers.ts';
import { reply, refusal } from './fake-model.ts';
import { createLiveQuoteRunner, pairedHeadline, readQuoteResponse, recordedAnswerLabel, rowReplay, scopeRecords } from '../web/shell.js';
import { pairedBars } from '../web/presentation.js';
import { verifyReceipt } from '../web/receipt.js';
import { runRoute } from '../web/app.js';

function response() {
  return { status: 0, text: '', headersSent: false, destroyed: false, headers: {} as Record<string, string>,
    setHeader(name: string, value: string) { this.headers[name] = value; },
    writeHead(status: number, headers = {}) { this.status = status; this.headers = { ...this.headers, ...headers }; this.headersSent = true; return this; },
    write(chunk: string) { this.text += chunk; return true; },
    end(chunk = '') { this.text += chunk; return this; },
  };
}
function request(body: unknown, method = 'POST') {
  const req = Readable.from([JSON.stringify(body)]) as IncomingMessage;
  req.method = method;
  return req;
}

test('web handler streams synthetic progress and downloadable files without network or leaked credentials', async t => {
  const key = env(t, 'COINGECKO_API_KEY'), rpcKey = env(t, 'SOLANA_RPC_URL');
  const res = response();
  await handler(request({ demo: true }), res as unknown as ServerResponse);
  assert.equal(res.status, 200); assert.equal(res.headers['content-type'], 'application/x-ndjson; charset=utf-8');
  const lines = res.text.trim().split('\n').map(s => JSON.parse(s));
  assert.equal(lines[0].type, 'start');
  assert.equal(lines.filter(m => m.type === 'tier').length, 3);
  assert.equal(lines.filter(m => m.type === 'decision').length, 3);
  const final = lines.at(-1);
  assert.equal(final.type, 'complete'); assert.ok(final.files['events.csv']); assert.ok(final.files['report.html']);
  assert.ok(final.files['koinly/SyntheticTradeMint.csv']);
  assert.ok(!res.text.includes(key)); assert.ok(!res.text.includes(rpcKey));
});

test('web handler rejects invalid input/methods before upstream work', async () => {
  const invalid = response();
  await handler(request({ wallet: 'bad', from: '2026-01-01', to: '2026-12-01' }), invalid as unknown as ServerResponse);
  assert.equal(invalid.status, 400); assert.match(invalid.text, /Enter a Solana/);
  const reversed = response();
  await handler(request({ wallet, from: '2026-12-01', to: '2026-01-01' }), reversed as unknown as ServerResponse);
  assert.equal(reversed.status, 400);
  const wrongMethod = response();
  await handler(request({}, 'GET'), wrongMethod as unknown as ServerResponse);
  assert.equal(wrongMethod.status, 405);
});

test('web script parses on Node 22 without build dependencies', async () => {
  const html = await readFile(new URL('../web/app.html', import.meta.url), 'utf8');
  assert.match(html, /<script type="module" src="app.js"><\/script>/);
  for (const file of ['app.js', 'data.js', 'case.js', 'copy.js', 'seal.js', 'config.js', 'shell.js', 'receipt.js']) {
    await import(new URL(`../web/${file}`, import.meta.url).href);
  }
});

const webFile = (name: string) => readFile(new URL(`../web/${name}`, import.meta.url), 'utf8');
const webJson = async (name: string) => JSON.parse(await webFile(name));

test('all web CSS uses the shared palette and the Method view inherits its theme', async () => {
  const files = await readdir(new URL('../web/', import.meta.url), { recursive: true });
  for (const file of files.filter(name => name.endsWith('.css'))) {
    const css = await webFile(file);
    assert.doesNotMatch(css, /#f2ff66\b|--bg\s*:\s*#000(?=[;\s}]|$)/i, file);
    for (const [, declarations] of css.matchAll(/[^{}]*\.batch-method\b[^{}]*\{([^{}]*)\}/g)) {
      assert.doesNotMatch(declarations, /--(?:bg|paper|ink(?:-[\w-]+)?|muted|line|card|sunken|surface|accent(?:-[\w-]+)?|problem-[\w-]+)\s*:/, file);
    }
  }
  for (const file of ['style.css', 'shell.css']) assert.match(await webFile(file), /^@import "tokens\.css";/);
  const app = await webFile('app.html');
  assert.match(app, /id="theme"[^>]*aria-label="Toggle dark theme" aria-pressed="false">dark</);
});

test('landing labels the recorded answer with separate evidence and replay times', async () => {
  const receipt = readQuoteResponse(await webJson('runs/mcp_check_quote_sndk.json')).receipt;
  assert.equal(recordedAnswerLabel(receipt),
    'Recorded answer · evidence fetched 2026-12-04 17:14 UTC · replayed 2026-12-06 22:54 UTC');
  const landing = await webFile('index.html');
  for (const id of ['seal-time', 'seal-slot', 'quote-verdict', 'quote-price', 'quote-multiplier', 'quote-cutoff', 'quote-hash']) {
    assert.ok(landing.includes(`id="${id}"`), id);
  }
  assert.match(landing, /Not checked yet/);
});

test('studio landing has an evidence canvas, three proof windows, and links to the recorded app', async () => {
  const [shell, app, js, css, config] = await Promise.all(['index.html', 'app.html', 'shell.js', 'shell.css', 'config.js'].map(webFile));
  assert.match(shell, /class="hero"/);
  assert.match(shell, /id="headline-number"/);
  assert.equal((shell.match(/<h1(?:\s|>)/g) ?? []).length, 1);
  assert.equal((shell.match(/<article\b[^>]*\bdata-block\b/g) ?? []).length, 3);
  assert.match(shell, /class="link-row /);
  for (const label of ['app.html#/case', 'app.html#/run', 'app.html#/method']) assert.ok(shell.includes(label));
  for (const id of ['screen', 'drawer', 'wallet-form', 'ask-form']) assert.ok(app.includes(`id="${id}"`));
  assert.match(shell, /<canvas id="evidence-scope"[^>]*tabindex="0"/);
  assert.match(shell, /<details class="audit-log"><summary>Developer audit log<\/summary>/);
  assert.doesNotMatch(shell + css, /hero-bierstadt/);
  const tokens = await webFile('tokens.css');
  assert.match(tokens, /prefers-reduced-motion: reduce/);
  assert.match(tokens, /Atkinson Hyperlegible Next/);
  for (const html of [shell, app]) assert.match(html, /<footer class="ascii-footer">/);
  const origins = new Set([shell, js, css, config].flatMap(source =>
    [...source.matchAll(/https?:\/\/[^\s"'`<>]+/g)].map(match => new URL(match[0]).origin)));
  origins.delete('http://www.w3.org'); // Inline artwork namespace.
  assert.deepEqual([...origins].sort(), ['https://cryptobebra.xyz', 'https://github.com', 'https://priceroot.cryptobebra.xyz', 'https://solscan.io', 'https://youtu.be']); // The MCP connect box falls back to the hosted origin. // Seal reads go through /api/seal-rpc.
});

test('evidence scope reads actual verdicts, a predeclared pool, and the daily trade window', async () => {
  const { samples, rnld, warren, qepe } = await scopeRecords(webJson);
  assert.deepEqual(new Set(samples.map(sample => sample.tone)), new Set(['nearest', 'sealed', 'refused', 'priced']));
  assert.match(rnld.verdict, /Nearest trades · \$0\.0000539/);
  assert.match(rnld.delta, /914 s/);
  assert.equal(warren.verdict, 'Sealed · pool universe');
  assert.match(qepe.delta, /≤ 1 s/);
  assert.equal(samples[0], rnld);
});

test('studio benchmark charts show both errors against the same matched market rows', async () => {
  const batch = await webJson('runs/batch.json');
  const pair = batch.universes.find(universe => universe.id === 'v1').sealed.paired.market;
  const html = pairedBars(pair);
  assert.equal((html.match(/data-n="106"/g) ?? []).length, 4);
  for (const value of ['1.51%', '11.71%', '0.94%', '33.96%']) assert.ok(html.includes(value));
  assert.equal(pairedBars({ ...pair, naive: { ...pair.naive, n: 135 } }), '');
});

test('shell forwards legacy hash routes on load and hash changes', async () => {
  const inline = (await webFile('index.html')).match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(inline);
  const targets: string[] = [];
  const location = { hash: '#/method', replace: (target: string) => targets.push(target) };
  let changed: () => void = () => assert.fail('Missing hashchange handler');
  runInNewContext(inline, { location, addEventListener(event: string, handler: () => void) {
    assert.equal(event, 'hashchange');
    changed = handler;
  } });
  for (const hash of ['#replay', '#/case', '#/run/daily/example', '']) {
    location.hash = hash;
    changed();
  }
  assert.deepEqual(targets, ['app.html#/method', 'app.html#/case', 'app.html#/run/daily/example']);
});

test('shell formats the paired results and replays the packed row with the original CSV', async () => {
  const [batch, casePack] = await Promise.all([webJson('runs/batch.json'), webJson('cases/sndk_csv_row.json')]);
  assert.equal(pairedHeadline(batch), '1.51% vs 11.7% baseline · median error, same 106 held-out rows');
  const row = rowReplay(casePack);
  assert.equal(row.missingPrice, '$0');
  assert.equal(row.row, casePack.task.input);
  assert.equal(row.candidates.filter(candidate => candidate.match).length, 1);
  assert.equal(row.candidates.find(candidate => candidate.match)?.mint, casePack.mint);
  assert.equal(row.multiplier, casePack.task.display_multiplier);
  assert.deepEqual(row.pools.map(pool => pool.unit), ['per raw unit', 'per display unit']);
  assert.equal(row.displayPrice, casePack.task.context.display_price);
  assert.equal(row.ratio, casePack.primary.text);
  assert.deepEqual(row.csv, casePack.task.koinly);
});

test('shell live quote uses the MCP contract, verifies the packed answer, and stops after three attempts', async () => {
  const [preset, recorded] = await Promise.all([webJson('cases/sndk_raw_quote.json'), webJson('runs/mcp_check_quote_sndk.json')]);
  const args = { mint: preset.mint, time: preset.time, price_usd: preset.quote.quoted_price_usd };
  let attempts = 0, release: (response: Response) => void = () => assert.fail('Missing request');
  const runner = createLiveQuoteRunner(async (url, options) => {
    assert.equal(url, '/api/mcp');
    assert.equal(options.method, 'POST');
    assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(options.body), { jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'check_quote', arguments: args } });
    if (++attempts === 1) return new Promise(resolve => { release = resolve; });
    if (attempts === 2) throw new TypeError('Network failure');
    return new Response('', { status: 503 });
  });
  const first = runner.run(args);
  assert.ok(runner.disabled);
  assert.deepEqual(await runner.run(args), { state: 'busy' });
  release(Response.json(recorded));
  const answer = await first;
  assert.equal(answer.state, 'done');
  assert.equal(answer.result.verdict, 'inconsistent');
  assert.deepEqual(await verifyReceipt(answer.result.receipt), { ok: true });
  assert.deepEqual(answer.result, readQuoteResponse(recorded));
  assert.deepEqual(await runner.run(args), { state: 'network' });
  assert.deepEqual(await runner.run(args), { state: 'http', code: 503 });
  assert.deepEqual(await runner.run(args), { state: 'capped' });
  assert.equal(attempts, 3);
  assert.ok(runner.disabled);
  const controller = new AbortController();
  const timeout = createLiveQuoteRunner(async () => { controller.abort(); throw new Error('Abort'); }, () => controller.signal);
  assert.deepEqual(await timeout.run(args), { state: 'timeout' });
  const invalid = createLiveQuoteRunner(async () => Response.json({ result: { isError: true } }));
  assert.deepEqual(await invalid.run(args), { state: 'invalid', reason: 'The server could not check the quote.' });
});

test('live API uses only the request key, requires its model, and keeps environment-only runs fixed', async t => {
  const serverKey = env(t, 'OPENAI_API_KEY', 'server-key-never-used');
  env(t, 'OPENAI_MODEL', 'server-model-never-used'); env(t, 'OPENAI_INPUT_USD_PER_M', '1'); env(t, 'OPENAI_OUTPUT_USD_PER_M', '1');
  env(t, 'COST_CAP_USD', '0.10');
  const beforeCg = HttpClient.prototype.cg, beforeRpc = HttpClient.prototype.rpc, beforeFetch = globalThis.fetch;
  t.after(() => { HttpClient.prototype.cg = beforeCg; HttpClient.prototype.rpc = beforeRpc; globalThis.fetch = beforeFetch; });
  HttpClient.prototype.cg = async function(path) {
    this.calls++;
    if (path === '/coins/list') return [];
    if (path.endsWith('/trades')) return { data: [] };
    if (path.endsWith('/transfers')) return { data: [transfer()] };
    throw new HttpError(404);
  };
  HttpClient.prototype.rpc = async () => ({ result: null });
  let modelCalls = 0;
  globalThis.fetch = async (url, init) => {
    modelCalls++; assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal((init!.headers as any).authorization, 'Bearer run-only-secret');
    const body = JSON.parse(String(init?.body)); assert.equal(body.model, 'request-selected');
    assert.ok(!JSON.stringify(body).includes(serverKey)); assert.ok(!JSON.stringify(body).includes('run-only-secret'));
    const response = reply('finish', { proposed_outcome: refusal, memo: 'Could not determine: not_indexed.' });
    response.message.content = 'run-only-secret';
    return new Response(JSON.stringify({ choices: [{ message: response.message }], usage: response.usage }));
  };
  const body = { wallet, from: '2026-06-01', to: '2026-06-02' }, withKey = request({ ...body, model: 'request-selected' });
  withKey.headers = { 'x-openai-key': 'run-only-secret' };
  const live = response(); await handler(withKey, live as unknown as ServerResponse);
  assert.equal(modelCalls, 1); assert.ok(!live.text.includes('run-only-secret')); assert.equal(process.env.OPENAI_API_KEY, serverKey);
  const completed = live.text.trim().split('\n').map(s => JSON.parse(s)).at(-1);
  assert.equal(completed.type, 'complete'); assert.ok(JSON.parse(completed.files['investigations.json'])[0].model.exchanges.length);
  const fixed = response(); await handler(request(body), fixed as unknown as ServerResponse);
  assert.equal(modelCalls, 1); assert.equal(fixed.status, 200);
  const missing = request(body); missing.headers = { 'x-openai-key': 'run-only-secret' };
  const invalid = response(); await handler(missing, invalid as unknown as ServerResponse);
  assert.equal(invalid.status, 400); assert.match(invalid.text, /Set model/); assert.equal(modelCalls, 1);
});

test('landing evidence links open the newest published daily run and the QEPE row drawer', async () => {
  const landing = await webFile('index.html'), days = await webJson('runs/daily.json');
  const newest = [...days].sort((a: any, b: any) => b.day.localeCompare(a.day))[0];
  // The deep link is a watchlist wallet, so it says so; the adjacent fresh-run teaser has its own recorded time (daily-site test).
  const latest = /<a class="arrow-link" href="app\.html(#\/run\/daily\/[^"]+)">see the latest watchlist run/.exec(landing)?.[1];
  const route = runRoute(latest ?? '');
  assert.equal(route?.day, newest.day);
  const wallet = newest.wallets.find((w: any) => w.wallet === route!.wallet);
  assert.ok(wallet && wallet.investigated > 0 && wallet.investigated === wallet.discovered, 'a complete run with rows');
  const qepe = 'app.html?row=QEPE#/run/daily/2026-12-04/27xB5gydCM7LPcDuJA6oNShGTVSAeNjmi5r95uB5z2cK';
  assert.ok(landing.includes(`href="${qepe}">open the row</a>`));
  const run = await webJson('runs/daily/2026-12-04-27xB5gydCM7LPcDuJA6oNShGTVSAeNjmi5r95uB5z2cK.json');
  assert.ok(run.investigations.some((r: any) => r.event.symbol === 'QEPE'));
  assert.equal((await scopeRecords(webJson)).qepe.href, qepe);
});

test('landing and footer keep mainnet seals to published runs and call live outputs SHA-256 receipts', async () => {
  const landing = await webFile('index.html'), footer = await webFile('presentation.js');
  assert.doesNotMatch(landing + footer, /every price receipt is sealed|every answer sealed|every run is sealed|both are sealed,/i);
  assert.match(landing, /<meta name="description" content="[^"]*Published daily and benchmark runs are sealed on Solana mainnet; live quote checks and swap recoveries return a SHA-256 receipt\.">/);
  assert.match(landing, /live quotes and swap recoveries get a SHA-256 receipt; published daily and benchmark runs are sealed on\s+<span class="chip"><i class="dot-solana" aria-hidden="true"><\/i>solana<\/span> mainnet\./);
  assert.match(landing, /what is a seal\?[^]*?a live quote check or swap recovery gets a SHA-256 integrity receipt, not a memo\./);
  assert.match(footer, /published runs sealed on mainnet; live quotes and recoveries get a SHA-256 receipt\./);
  // Attribution stays: CoinGecko, GeckoTerminal and the studio.
  assert.match(footer, /Data provided by CoinGecko/); assert.match(footer, /made at cryptobebra studio\. market data from the coingecko api and geckoterminal/);
});

test('phone tabs shrink and wrap so the daily-proof tab is never clipped', async () => {
  const css = await webFile('shell.css');
  const phone = /@media \(max-width: 640px\) \{\s*\.modes button \{([^}]*)\}/.exec(css)?.[1] ?? '';
  for (const rule of ['flex: 1 1 0', 'min-width: 0', 'white-space: normal', 'line-height: 1.2', 'height: auto', 'min-height: 44px']) assert.ok(phone.includes(rule), rule);
  assert.ok(css.indexOf('@media (max-width: 640px)') > css.indexOf('@media (max-width: 860px)'), 'the phone rule comes after the tablet rule');
});
