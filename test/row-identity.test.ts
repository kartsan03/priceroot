import test from 'node:test';
import assert from 'node:assert/strict';
import { ask } from '../src/ask.ts';
import * as recovery from '../src/tools/recovery.ts';
import { base58Encode } from '../src/seal.ts';
import { cgTime } from '../src/events.ts';
import { cgUrl } from '../src/http.ts';
import type { DataClient, Query } from '../src/http.ts';
import { reply, refusal } from './fake-model.ts';
import { time, trade } from './helpers.ts';

const { match_row, resolve_ticker, acceptableCandidates } = recovery;
const mint = (n: number) => base58Encode(Buffer.alloc(32, n));
const listedMint = mint(1), heldMint = mint(2), row = `${time},ROW,111`;
const coins = [{ id: 'synthetic-row', name: 'Synthetic row', symbol: 'row', platforms: { solana: listedMint } }];
const pool = (mint: string, reserve: number, created = '2026-05-01T00:00:00Z', id = mint) => ({ id: `solana_${id}`,
  attributes: { address: id, name: 'ROW / SOL', reserve_in_usd: String(reserve), volume_usd: { h24: String(reserve / 2) }, pool_created_at: created },
  relationships: { base_token: { data: { id: `solana_${mint}` } } } });
function client(rows = [pool(listedMint, 52700), pool(heldMint, 8300)], trades: (mint: string, params: Query) => any = () => ({ data: [] })) {
  const requests: Array<{ path: string; params: Query }> = [];
  const http: DataClient = { calls: 0, evidence: new Map(),
    async cg(path, params = {}) {
      this.calls++; requests.push({ path, params });
      this.evidence!.set(cgUrl(path, params), { url: cgUrl(path, params), fetched_at: time });
      if (path === '/coins/list') return params.status === 'inactive' ? [] : structuredClone(coins);
      if (path === '/onchain/search/pools') return { data: rows };
      if (path.endsWith('/trades/range')) return trades(path.split('/').at(-3)!, params);
      if (path.endsWith('/info')) return { data: { attributes: { symbol: 'ROW' } } };
      if (path.endsWith('/pools')) return { data: [] };
      if (path.includes('/ohlcv/')) return { data: { attributes: { ohlcv_list: [] } } };
      throw new Error('Unscripted evidence request ' + path);
    },
    async rpc() { return { result: { value: { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: { parsed: { type: 'mint', info: {} } } } } }; },
  };
  return { http, requests };
}
const fill = (mint: string, id = 'row-fill', patch: Record<string, unknown> = {}) => trade(id, { to_token_address: mint, to_token_amount: '111', ...patch });
const withMatches = (candidates: any[], matches: any) => candidates.map(c => ({ ...c, match_result: matches.candidates.find((r: any) => r.mint === c.mint) }));

test('unique row match overrides a dominant listed coin and retains its trade evidence', async () => {
  const { http } = client([pool(listedMint, 100000), pool(heldMint, 1000)], m => ({ data: [fill(m, m, { to_token_amount: m === heldMint ? '111' : '222' })] }));
  const resolved = await resolve_ticker(http, 'ROW', coins), matches = await match_row(http, resolved.candidates, time, '111');
  const accepted = acceptableCandidates(withMatches(resolved.candidates, matches));
  assert.equal(accepted.length, 1); assert.equal(accepted[0].mint, heldMint);
  assert.deepEqual(accepted[0].match_result.trades, [{ tx_hash: heldMint, time, amount: 111, side: 'buy', price_usd: 2, offset_seconds: 0 }]);
  assert.ok(accepted[0].match_result.evidence[0].url.includes('/trades/range'));
});

test('same-symbol listed coin without row match or 10x reserve dominance refuses, including quotes', async () => {
  for (const input of [row, `ROW at $2 on ${time}`]) {
    const { http } = client(), result = await ask(input, { http });
    assert.equal(result.tier.cause, 'ambiguous_input'); assert.equal(result.mint, null); assert.equal(result.rows.length, 0);
    assert.deepEqual(result.candidates.map(c => [c.listed, c.reserve_usd, c.volume_24h_usd, c.match_result?.status ?? null]),
      [[true, 52700, 26350, input === row ? 'no_match' : null], [false, 8300, 4150, input === row ? 'no_match' : null]]);
  }
  assert.deepEqual(acceptableCandidates([{ mint: listedMint, listed: false, lookalike: false }, { mint: heldMint, listed: false, lookalike: true }]), []);
});

test('a sole listed candidate needs at least 10x the largest rival reserve, with unknown reserves refusing', async () => {
  for (const [reserve, expected] of [[82999, null], [83000, listedMint], [83001, listedMint]] as const) {
    const { http } = client([pool(listedMint, reserve), pool(heldMint, 8300)]), result = await ask(`ROW at $2 on ${time}`, { http });
    assert.equal(result.mint, expected);
  }
  assert.deepEqual(acceptableCandidates([{ mint: listedMint, listed: true, reserve_usd: 1e9 }, { mint: heldMint, reserve_usd: null }]), []);
});

test('earliest search pool opening survives duplicates; created-after-row candidates skip trade reads', async () => {
  const before = '2026-05-01T00:00:00Z', after = '2026-06-02T00:00:00Z';
  const { http, requests } = client([pool(listedMint, 10, after), pool(heldMint, 20, after, 'late'), pool(heldMint, 30, before, 'early'), pool(heldMint, 30, before, 'early')]);
  const resolved = await resolve_ticker(http, 'ROW', coins);
  assert.deepEqual(resolved.candidates.map((c: any) => [c.first_pool_created_at, c.reserve_usd, c.volume_24h_usd]), [[after, 10, 5], [before, 50, 25]]);
  const result = await match_row(http, resolved.candidates, time, 111);
  assert.equal(result.candidates[0].status, 'skipped'); assert.equal(result.candidates[0].reason, 'created_after_row');
  assert.equal(result.candidates[1].status, 'no_match');
  assert.deepEqual(requests.filter(r => r.path.endsWith('/trades/range')).map(r => r.path.split('/').at(-3)), [heldMint]);
  assert.deepEqual(acceptableCandidates(withMatches([resolved.candidates[0]], result)), []);
});

test('two row-matched mints refuse even when one is the dominant listed candidate', async () => {
  const { http } = client([pool(listedMint, 100000), pool(heldMint, 1000)], m => ({ data: [fill(m)] }));
  const resolved = await resolve_ticker(http, 'ROW', coins), matched = await match_row(http, resolved.candidates, time, 111);
  assert.equal(matched.candidates.filter((c: any) => c.status === 'matched').length, 2);
  assert.deepEqual(acceptableCandidates(withMatches(resolved.candidates, matched)), []);
  assert.equal((await ask(row, { http })).tier.cause, 'ambiguous_input');
});

test('match_row checks all token-side amounts in two pages within 0.1% and 120 seconds, retaining signed offsets', async () => {
  const at = Date.parse(time) / 1000, stamp = (offset: number) => new Date((at + offset) * 1000).toISOString();
  const { http, requests } = client([], (_m, params) => ({ data: params.cursor ? [
    fill(heldMint, 'sell', { from_token_address: heldMint, to_token_address: listedMint, from_token_amount: '111.111', to_token_amount: '999', price_from_in_usd: '3', block_timestamp: stamp(120) }),
    fill(heldMint, 'other-token', { to_token_address: listedMint }),
  ] : [
    ...Array.from({ length: 8 }, (_, i) => fill(heldMint, `near-${i}`, { to_token_amount: '222', block_timestamp: stamp(i) })),
    fill(heldMint, 'buy', { to_token_amount: '110.889', block_timestamp: stamp(-120) }),
    fill(heldMint, 'outside-amount', { to_token_amount: '111.112' }),
    fill(heldMint, 'outside-time', { block_timestamp: stamp(121) }),
    fill(heldMint, 'missing-hash', { tx_hash: '' }),
  ], meta: { next_cursor: params.cursor ? 'third' : 'second' } }));
  const result = await match_row(http, [{ mint: heldMint }], time, '-111'), match = result.candidates[0];
  assert.deepEqual(match.trades.map((t: any) => [t.tx_hash, t.amount, t.side, t.price_usd, t.offset_seconds]),
    [['buy', 110.889, 'buy', 2, -120], ['sell', 111.111, 'sell', 3, 120]]);
  assert.equal(match.sampled, true); assert.equal(result.evidence.length, 2); assert.equal(requests.length, 2);
  assert.deepEqual(requests.map(r => r.params), [{ from: cgTime(at - 120), to: cgTime(at + 180), per_page: 300, cursor: undefined },
    { from: cgTime(at - 120), to: cgTime(at + 180), per_page: 300, cursor: 'second' }]);
  await assert.rejects(match_row(http, Array.from({ length: 6 }, (_, i) => ({ mint: mint(i + 1) })), time, 111), /Invalid row match/);
});

test('fixed planner resolves a CSV ticker row through its matching trade', async () => {
  const { http } = client(undefined, m => ({ data: m === heldMint ? [fill(m)] : [] })), result = await ask(row, { http });
  assert.equal(result.mint, heldMint); assert.equal(result.rows.length, 1); assert.equal(result.rows[0].event.amount, '111');
  const match = result.trace.find(t => t.tool === 'match_row')!;
  assert.deepEqual(match.input, { mints: [listedMint, heldMint], time: new Date(time).toISOString(), amount: '111' });
  assert.equal(result.candidates.find(c => c.mint === heldMint).match_result.trades[0].tx_hash, 'row-fill');
});

test('fixed planner checks at most 20 eligible candidates in reserve order, in batches of at most five', async () => {
  const rows = Array.from({ length: 23 }, (_, i) => pool(mint(i + 1), i + 1));
  const { http, requests } = client(rows), result = await ask(row, { http });
  assert.equal(result.tier.cause, 'ambiguous_input');
  assert.deepEqual(requests.filter(r => r.path.endsWith('/trades/range')).map(r => r.path.split('/').at(-3)), rows.slice(3).reverse().map(r => r.relationships.base_token.data.id.slice(7)));
  assert.deepEqual(result.trace.filter(t => t.tool === 'match_row').map(t => (t.input.mints as string[]).length), [5, 5, 5, 5]);
});

test('model triage can match_row then finish the matched mint; an unmatched finish is never accepted', async () => {
  for (const selected of [heldMint, listedMint]) {
    const { http } = client(undefined, m => ({ data: m === heldMint ? [fill(m)] : [] }));
    const model = { complete: async (req: any) => {
      if (!req.event_id.startsWith('ask:triage:')) return reply('finish', { proposed_outcome: refusal, memo: 'Could not determine: not_indexed.' });
      const schema = req.tools.find((t: any) => t.function.name === 'match_row');
      if (!req.forceFinish) assert.deepEqual(Object.keys(schema.function.parameters.properties).sort(), ['mints', 'reason']);
      return req.messages.some((m: any) => m.role === 'tool') ? reply('finish', { mint: selected }) : reply('match_row', { mints: [listedMint, heldMint] });
    } };
    const result = await ask(row, { http, planner: 'llm', model });
    if (selected === heldMint) {
      assert.equal(result.mint, heldMint); assert.equal(result.rows.length, 1); assert.equal(result.triage_model!.exchanges.length, 2);
      assert.equal(result.trace.find(t => t.tool === 'match_row')!.input.amount, '111');
    } else {
      assert.equal(result.tier.cause, 'ambiguous_input'); assert.equal(result.mint, null); assert.equal(result.rows.length, 0);
      assert.ok(result.trace.some(t => t.result.status === 'identity_not_accepted'));
    }
  }
});

test('model row matching cannot supply another amount, time, unknown mint, or more than 20 mints; rule checks use the row', async () => {
  for (const args of [{ mints: [heldMint], amount: '222' }, { mints: [heldMint], time: '2026-07-01T00:00:00Z' },
    { mints: [mint(3)] }, { mints: Array.from({ length: 21 }, (_, i) => mint(i + 1)) }]) {
    const { http } = client(), result = await ask(row, { http, planner: 'llm', model: { complete: async () => reply('match_row', args) } });
    assert.equal(result.tier.cause, 'ambiguous_input');
    for (const step of result.trace.filter(t => t.tool === 'match_row')) {
      assert.equal(step.input.amount, '111'); assert.equal(step.input.time, new Date(time).toISOString()); assert.equal(step.input.added_by, 'rule check');
    }
  }
});

test('model match_row with more than five mints runs in batches', async () => {
  const rows = Array.from({ length: 6 }, (_, i) => pool(mint(i + 1), 100 + i)), mints = rows.map(r => r.relationships.base_token.data.id.slice(7));
  const { http, requests } = client(rows, m => ({ data: m === mints[5] ? [fill(m)] : [] }));
  const model = { complete: async (req: any) => {
    if (!req.event_id.startsWith('ask:triage:')) return reply('finish', { proposed_outcome: refusal, memo: 'Could not determine: not_indexed.' });
    return req.messages.some((m: any) => m.role === 'tool') ? reply('finish', { mint: mints[5] }) : reply('match_row', { mints });
  } };
  const result = await ask(row, { http, planner: 'llm', model });
  assert.equal(result.mint, mints[5]);
  const step = result.trace.find(t => t.tool === 'match_row')!;
  assert.equal(step.result.candidates.length, 6); assert.equal(step.input.added_by, undefined);
  assert.ok(requests.filter(r => r.path.endsWith('/trades/range')).length >= 6);
});

test('a model that finishes without matching gets the unchecked candidates tested by rule', async () => {
  const { http } = client(undefined, m => ({ data: m === heldMint ? [fill(m)] : [] }));
  const model = { complete: async (req: any) => req.event_id.startsWith('ask:triage:') ? reply('finish', { mint: null }) :
    reply('finish', { proposed_outcome: refusal, memo: 'Could not determine: not_indexed.' }) };
  const result = await ask(row, { http, planner: 'llm', model });
  assert.equal(result.mint, heldMint);
  assert.equal(result.trace.find(t => t.tool === 'match_row')!.input.added_by, 'rule check');
});

test('a model reading of a row the parser rejects is used only when grounded in the text and matched by a trade', async () => {
  const { groundedReading } = await import('../src/ask.ts');
  const { parseInput } = await import('../src/parse.ts');
  const read = (s: string) => parseInput(s, () => Date.parse('2026-12-06T00:00:00Z'));
  const clean = '2026-06-01 12:00:00,ROW,111';
  for (const messy of ['01.06.2026 13:00:00 CET,ROW,111', '2026-06-01 12:00:00;ROW;111,0', 'received 111 ROW on June 1, 2026 at 12:00:00 UTC', 'ROW,2026-06-01 12:00:00,111'])
    assert.ok(groundedReading(messy, read(clean)), messy);
  assert.equal(groundedReading('01.06.2026 13:00:00 CET,ROW,111', read('2026-06-01 12:00:00,ROW,112')), null);
  assert.equal(groundedReading('01.06.2026 13:00:00 CET,ROW,111', read('2026-06-01 12:01:00,ROW,111')), null);
  assert.equal(groundedReading('01.06.2026 13:00:00 CET,ROW,111', read('2026-06-01 12:00:00,OTHER,111')), null);
  // End to end: the model rewrites the row; a matching trade proves identity; without one the row is refused.
  const messy = 'received 111 ROW on June 1, 2026 at 12:00:00 UTC';
  for (const matched of [true, false]) {
    const { http } = client(undefined, m => ({ data: matched && m === heldMint ? [fill(m)] : [] }));
    let step = 0;
    const model = { complete: async (req: any) => {
      if (!req.event_id.startsWith('ask:triage:')) return reply('finish', { proposed_outcome: refusal, memo: 'Could not determine: not_indexed.' });
      step++;
      return step === 1 ? reply('parse_input', { text: clean }) : step === 2 ? reply('resolve_ticker', { query: 'ROW' }) :
        step === 3 ? reply('match_row', { mints: [listedMint, heldMint] }) : reply('finish', { mint: heldMint });
    } };
    const result = await ask(messy, { http, planner: 'llm', model });
    assert.ok(result.trace.some(t => t.tool === 'parse_input' && t.result.adopted), 'reading adopted');
    if (matched) { assert.equal(result.mint, heldMint); assert.equal(result.rows.length, 1); assert.equal(result.rows[0].event.time, '2026-06-01T12:00:00.000Z'); }
    else { assert.equal(result.mint, null); assert.equal(result.tier.cause, 'ambiguous_input'); }
  }
});
