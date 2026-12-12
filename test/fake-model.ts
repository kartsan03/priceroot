import type { ModelClient, ModelReply, ModelRequest } from '../src/llm.ts';

export const refusal = { tier: 'could_not_determine', result_type: 'refusal', price_usd: null, band: null, mid_usd: null, cause: 'not_indexed' };
export function reply(name: string, args: Record<string, unknown>, prompt = 100): ModelReply {
  return { message: { role: 'assistant', content: null, tool_calls: [{ id: 'choice', type: 'function',
    function: { name, arguments: JSON.stringify({ reason: 'Inspect the available public evidence.', ...args }) } }] },
    usage: { prompt_tokens: prompt, completion_tokens: 40 }, cost_usd: (prompt + 40) / 1e6, latency_ms: 1 };
}
export function fakeModel(mode: 'shuffle' | 'skip' | 'repeat' = 'skip'): ModelClient {
  return { async complete(request: ModelRequest) {
    const turn = request.messages.filter(m => m.role === 'assistant').length;
    if (mode === 'repeat') return reply('fetch_trades', { window_seconds: 1800 });
    const order = [ ['fetch_trades', { window_seconds: 1800 }], ['check_pools', {}], ['fetch_candles', {}],
      ['fetch_trades', { window_seconds: 300 }], ['check_launch_window', {}], ['check_coverage_and_index', {}] ] as const;
    const prompt = Math.ceil(Buffer.byteLength(JSON.stringify({ messages: request.messages, tools: request.tools })) / 4);
    if (mode === 'shuffle' && turn < order.length) return reply(order[turn][0], order[turn][1], prompt);
    const card = JSON.parse(request.messages.find(m => m.role === 'user')!.content!);
    const known = card.known.exact_trade;
    const proposed = known ?? refusal;
    return reply('finish', { proposed_outcome: proposed,
      memo: known ? `Priced at $${known.price_usd} via ${known.tier}.` : 'Could not determine: not_indexed.' }, prompt);
  } };
}
