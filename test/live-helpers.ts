import { readFile } from 'node:fs/promises';
import { FixtureClient, FixtureMiss } from '../src/fixtures.ts';
import type { DataClient } from '../src/http.ts';
import type { ModelClient } from '../src/llm.ts';
import { reply, refusal } from './fake-model.ts';

export const SNDK = 'SNDKbwMUQvZhnLnxLduradgLHG5KrPuKwpnrkkGRhfH';
export const RNLD = '6VoGmoGsCP7eraJoXiQ6n3fTeJW4g6tap7cNRBEsXbD1';
export const listed = [{ id: 'sandisk-backpack-securities', symbol: 'sndk', name: 'SNDK', platforms: { solana: SNDK } }];
export const liveInputs: Record<string, string> = {
  sndk_mixed: `${SNDK} at $103.60 on 2026-12-04T15:10:57Z`,
  sndk_raw_quote: `${SNDK} at $829.00 on 2026-12-04T17:00:00Z`,
  butthole_idle_pool: '4B8CdHPZ8ng1CtMP2Jk2W8wGAwJ5nJnap1deVsz2pump at $0.0008 on 2026-12-04T16:00:00Z',
  ai_idle_pool: '2T56GBrvcyeWWyhUAzsTFW4AcFag1nr7xyzrtZn7pump at $0.00093858 on 2026-12-04T16:30:00Z',
  ket_premay: '3SoP4d2sx7xTnRGebyPm4yGoS2y5m6U3Ak6p5832gcaKRWHCgEipRsvybTR4MGqZ5C665fg7SKcJmE16jqeHfEYP',
  llm_csv_ticker: '2026-11-20 14:06:38,RNLD,111',
  llm_ticker_quote: 'SNDK at $829 on 2026-12-04T17:00:00Z',
};
export function liveClient(name: string): DataClient {
  const clients = [new FixtureClient(new URL(`./fixtures/live/${name}/`, import.meta.url).pathname)];
  if (name === 'llm_ticker_quote') clients.push(new FixtureClient(new URL('./fixtures/live/sndk_raw_quote/', import.meta.url).pathname));
  const evidence = new Map();
  async function answer(run: (client: FixtureClient) => Promise<any>) {
    let last: unknown;
    for (const client of clients) {
      try { const result = await run(client); for (const [k, v] of client.evidence) evidence.set(k, v); return result; }
      catch (error) { if (!(error instanceof FixtureMiss)) throw error; last = error; }
    }
    throw last;
  }
  return { calls: 0, fixtureMode: false, evidence,
    async cg(path, params, ttl) { this.calls++; return path === '/coins/list' ? params?.status === 'inactive' ? [] : structuredClone(listed) : answer(c => c.cg(path, params, ttl)); },
    rpc: (key, method) => answer(c => c.rpc(key, method)),
  };
}
// Recorded model choices are replayed; missing finishes are explicit scripted continuations, never live model calls.
export async function liveModel(name: string): Promise<ModelClient> {
  const recorded = JSON.parse(await readFile(new URL(`./fixtures/live/${name}/replies.json`, import.meta.url), 'utf8'));
  let turn = 0;
  return { async complete(request) {
    if (!request.event_id.startsWith('ask:triage:')) return reply('finish', { proposed_outcome: refusal, memo: 'Could not determine: not_indexed.' });
    if (request.forceFinish) return reply('finish', { mint: name === 'llm_csv_ticker' ? RNLD : SNDK });
    if (turn < recorded.length) return { ...reply('parse_input', {}), message: recorded[turn++] };
    return reply('parse_input', { text: liveInputs[name] });
  } };
}
