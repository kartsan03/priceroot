export type Event = {
  id: string; kind: 'receipt' | 'swap'; time: string; mint: string; symbol: string;
  amount: string; counterparty: string | null; tx_hash: string; source_url?: string; source_fetched_at?: string;
};
export type Evidence = { url: string; fetched_at: string };
export type RecordRow = { id: string; attributes: Record<string, any>; source_url?: string; source_fetched_at?: string };
export type ListedCoin = { id: string; symbol: string; name: string; platforms: Record<string, string | null> };
export type Category = 'swap' | 'claim' | 'unsolicited_receipt' | 'lp_add' | 'lp_remove' | 'transfer_in' | 'mint' | 'unknown';
export type Cause = 'pre_coverage' | 'not_indexed' | 'launch_window' | 'pool_not_in_index' | 'suspect_pool' | 'no_market' | 'thin_evidence' | 'evidence_unavailable' | 'pool_list_incomplete' | 'scaled_amount' | 'ambiguous_input' | 'unit_unresolved' | 'scaled_unit_ambiguous';
export type TierName = 'exact_trade' | 'counter_leg' | 'nearest_trades' | 'candle_range' | 'could_not_determine';
export type Tier = {
  tier: TierName; price_usd: number | null; confidence: number; evidence_urls: string[];
  evidence: Evidence[]; reason: string; result_type: 'point' | 'range' | 'refusal';
  cause?: Cause; context: Cause[]; band?: [number, number]; mid_usd?: number;
  suggested_price_usd?: number; lookalike_of?: ListedCoin[]; conflict?: boolean;
  details?: Record<string, any>;
};
export type Decision = {
  category: Category; price_usd: number | null; tier_used: TierName; confidence: number;
  escalate: boolean; reason: string; evidence_urls: string[];
};
export type Trace = { tool: string; input: Record<string, unknown>; result: any };
export type Investigation = { event: Event; tier: Tier; decision: Decision; trace: Trace[]; classification?: any; indicative_usd?: number | null;
  coingecko_calls?: number; memo?: string; model?: import('./loop.ts').ModelInvestigation };
export type Progress = (message: Record<string, unknown>) => void;
export function numberOrNull(value: unknown): number | null {
  if ((typeof value !== 'number' && typeof value !== 'string') || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
export function seconds(time: string): number {
  const n = Date.parse(time) / 1000;
  if (!Number.isFinite(n)) throw new Error('Invalid UTC timestamp');
  return Math.floor(n);
}
export const solscan = (signature: string) => `https://solscan.io/tx/${encodeURIComponent(signature)}`;
export const poolLink = (address: string) => `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(address)}`;
