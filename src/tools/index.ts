import { FixtureMiss } from '../fixtures.ts';
import { CallCapError, HttpError, responseEvidence } from '../http.ts';
import type { DataClient } from '../http.ts';
import type { Extraction } from '../events.ts';
import type { Event, Trace, RecordRow, Tier } from '../types.ts';
import { price_at, token_profile, trades_near } from './market.ts';
import { parseInput } from '../parse.ts';
import { inactive_coin_lookup, resolve_ticker, checkQuote, quoteVerdict } from './recovery.ts';
import { resolveTier } from '../tiers.ts';
import { resolveTierV2 } from '../tiers_v2.ts';
import { counter_leg, scaled_amount_check } from './forensics.ts';
import type { Method } from '../method.ts';
import { resolvePoolUnits } from './units.ts';
import { seconds } from '../types.ts';
import { prior_contact, tx_details } from './wallet.ts';

export type DataTools = {
  method?: Method;
  parse_input(text: string): Promise<any>;
  resolve_ticker(query: string): Promise<any>;
  inactive_coin_lookup(query: string): Promise<any>;
  check_quote(price: number, tier?: Tier): Promise<any>;
  normalize_prices?(rows: RecordRow[]): Promise<any>;
  counter_leg(): Promise<any>;
  scaled_amount_check(mint?: string, time?: string, program?: string): Promise<any>;
  price_at(mint: string, time: string): Promise<any>;
  trades_near(mint: string, time: string, half?: number, beforeOnly?: boolean): Promise<any>;
  token_profile(mint: string): Promise<any>;
  tx_details(signature: string): Promise<any>;
  prior_contact(counterparty: string): Promise<any>;
};

export function createDataTools(http: DataClient, wallet: string, event: Event, extraction: Extraction, trace: Trace[], excludeTx?: string, blind = 0, method: Method = 'v2', beforeOnly = false): DataTools {
  const memo = new Map<string, any>();
  async function record(tool: string, input: Record<string, unknown>, run: () => Promise<any>) {
    const key = JSON.stringify([tool, input]);
    if (memo.has(key)) return memo.get(key);
    try {
      const result = await run();
      memo.set(key, result);
      trace.push({ tool, input, result: result ?? { status: 'unavailable' } });
      return result;
    } catch (error) {
      trace.push({ tool, input, result: { error: error instanceof CallCapError ? 'CoinGecko call cap reached' : 'Evidence request failed',
        evidence: [...(http.evidence?.values() ?? [])].filter(e => e.url.startsWith('https://') && e.url.includes(event.mint)) } });
      throw error;
    }
  }
  const excluded = async () => ({ status: 'excluded_from_estimate', category: 'unknown' });
  const transaction = (signature = event.tx_hash) => record('tx_details', { signature },
    beforeOnly ? excluded : () => tx_details(http, wallet, signature));
  const scale = (mint = event.mint, time = event.time, program?: string) => record('scaled_amount_check', { mint, time }, async () => {
    if (!beforeOnly && !blind && !program && mint === event.mint && event.tx_hash) {
      const tx = await transaction(); program = tx.token_programs?.[mint];
      if (tx.status === 'tx_failed') return { status: 'unknown', multiplier: null, evidence: [] };
    }
    try { return await scaled_amount_check(http, mint, time, program); }
    catch (error) {
      if (blind && error instanceof FixtureMiss) return { status: 'unknown', multiplier: null, fixture_miss: error.key, evidence: [] };
      throw error;
    }
  });
  const normalize = async (rows: RecordRow[]) => {
    const scaling = await scale();
    if (scaling.status !== 'ok') return { rows: [], scaled_unit_ambiguous: true, evidence: scaling.evidence };
    if (scaling.multiplier === 1) return { rows, evidence: [] };
    const anchor = await record('scaled_price_anchor', { mint: event.mint, time: event.time }, async () => {
      const profile = await result.token_profile(event.mint);
      const id = profile.coingecko_coin_id ?? extraction.coins.find(c => c.platforms.solana === event.mint)?.id;
      if (!id) return { price_usd: null, pools: profile.pools, pool_list_complete: profile.pool_list_complete, evidence: profile.evidence };
      const at = seconds(event.time), path = `/coins/${encodeURIComponent(id)}/market_chart/range`;
      const params = { vs_currency: 'usd', from: at - 3600, to: beforeOnly ? at - 2 : at + 3600 };
      let data: any;
      try { data = await http.cg(path, params); }
      catch (error) { if (!(error instanceof HttpError && error.status === 404)) throw error; }
      const points = (data?.prices ?? []).filter((p: any) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] > 0 && Math.abs(p[0] / 1000 - at) <= 3600 && (!beforeOnly || p[0] / 1000 < at - 2))
        .sort((a: number[], b: number[]) => Math.abs(a[0] / 1000 - at) - Math.abs(b[0] / 1000 - at) || a[0] - b[0]);
      return { coin_id: id, price_usd: points[0]?.[1] ?? null, point_time: points[0]?.[0] / 1000 || null,
        pools: profile.pools, pool_list_complete: profile.pool_list_complete, evidence: [...profile.evidence, ...responseEvidence(http, path, params)] };
    });
    const unitPools = beforeOnly ? anchor.pools.map((p: any) => ({ ...p, price_usd: null })) : anchor.pools;
    return { ...resolvePoolUnits(rows, event.mint, scaling.multiplier, unitPools, anchor.price_usd, anchor.pool_list_complete !== false),
      anchor: { coin_id: anchor.coin_id, price_usd: anchor.price_usd, point_time: anchor.point_time }, evidence: anchor.evidence };
  };
  const result: DataTools = {
    method,
    normalize_prices: normalize,
    parse_input: text => record('parse_input', { text }, async () => parseInput(text)),
    resolve_ticker: query => record('resolve_ticker', { query }, beforeOnly ? excluded : () => resolve_ticker(http, query, extraction.coins)),
    inactive_coin_lookup: query => record('inactive_coin_lookup', { query }, beforeOnly ? excluded : () => inactive_coin_lookup(http, query)),
    check_quote: (price, tier) => record('check_quote', { price }, async () => {
      if (beforeOnly) return quoteVerdict(price,
        tier ?? await resolveTierV2(event, [], result, { skipExact: true, skipCounter: true, beforeOnly: true }));
      const verified = tier ?? await resolveTier(event, extraction.trades, result, { skipExact: !!blind, skipCounter: !!blind });
      return checkQuote(http, event, price, verified, () => result.token_profile(event.mint),
        () => record('quote_candles', { mint: event.mint, time: event.time }, () => price_at(http, event.mint, event.time)), normalize);
    }),
    counter_leg: () => record('counter_leg', {}, async () => !beforeOnly && !blind && event.tx_hash ? counter_leg(http, event, extraction.coins, await transaction(), scale) : null),
    scaled_amount_check: scale,
    price_at: (mint, time) => record('price_at', { mint, time }, async () => {
      if (beforeOnly) return { low: null, high: null, mid_usd: null, interval: null, candle_time: null, candle_times: [], evidence: [] };
      const scaling = method === 'v2' ? await scale(mint, time) : null;
      if (scaling && (scaling.status !== 'ok' || scaling.multiplier !== 1)) return { low: null, high: null, mid_usd: null,
        interval: null, candle_time: null, candle_times: [], evidence: [], skipped_scaled_units: true,
        pool_provenance: 'Token candles mix unresolved pool units; skipped.' };
      return price_at(http, mint, time);
    }),
    trades_near: (mint, time, half = 60, before = false) => {
      const prior = beforeOnly || before;
      return record('trades_near', { mint, time, half, ...(prior ? { before_only: true } : {}) },
        () => trades_near(http, mint, time, excludeTx ?? event.tx_hash, half, blind, method === 'v2' ? normalize : undefined, 3, prior));
    },
    token_profile: mint => record('token_profile', { mint }, async () => {
      const profile = await token_profile(http, mint, extraction.coins, event.symbol, method);
      if (!beforeOnly) return profile;
      return { ...profile, pools: profile.pools.filter(p => !p.created_at || Date.parse(p.created_at) <= Date.parse(event.time))
        .map(({ address, created_at, url }) => ({ address, created_at, url })) };
    }),
    tx_details: signature => transaction(signature),
    prior_contact: counterparty => record('prior_contact', { counterparty, before: event.time },
      () => prior_contact(wallet, counterparty, event.time, extraction.transfers, extraction)),
  };
  return result;
}
