import { run } from './run.ts';
import type { DataClient } from './http.ts';
import type { Extraction } from './events.ts';
import type { Progress } from './types.ts';

// Small, explicitly synthetic API-shaped responses, never a replay of real CoinGecko data.
export async function demo(progress: Progress = () => {}) {
  const time = '2026-06-01T12:00:00Z';
  const extraction: Extraction = { events: [
    { id: 'synthetic-swap', kind: 'swap', time, mint: 'SyntheticTradeMint', symbol: 'DEMO', amount: '12', counterparty: 'SyntheticPool', tx_hash: 'SyntheticSwap' },
    { id: 'synthetic-receipt', kind: 'receipt', time, mint: 'SyntheticReceiptMint', symbol: 'DROP', amount: '25', counterparty: 'SyntheticSender', tx_hash: 'SyntheticReceipt' },
    { id: 'synthetic-empty', kind: 'receipt', time, mint: 'SyntheticEmptyMint', symbol: 'EMPTY', amount: '1000', counterparty: 'SyntheticSender', tx_hash: 'SyntheticEmpty' },
  ], trades: [{ id: 'demo-trade', source_url: 'https://pro-api.coingecko.com/api/v3/onchain/networks/solana/wallets/SYNTHETIC/trades',
    source_fetched_at: time, attributes: { tx_hash: 'SyntheticSwap', from_token_address: 'SyntheticQuoteMint', to_token_address: 'SyntheticTradeMint',
      to_token_amount: '12', price_to_in_usd: '2', pool_address: 'SyntheticPool' } }],
  transfers: [], coins: [], complete: true, warnings: ['SYNTHETIC OFFLINE DEMO. All events, prices and source identifiers are invented fixtures for interface testing; no live claims.'],
  from: '2026-06-01', to: '2026-06-02' };
  const http = { calls: 0, cg: async (path: string) => {
    if (path.endsWith('/info')) return { data: { attributes: { symbol: 'SYNTHETIC', name: 'Synthetic fixture' } } };
    if (path.endsWith('/pools')) return { data: path.includes('EmptyMint') ? [] : [{ id: 'solana_SyntheticPool', attributes: { address: 'SyntheticPool', reserve_in_usd: '100' } }] };
    if (path.endsWith('/trades/range')) return { data: [] };
    if (/\/ohlcv\/(hour|minute)$/.test(path)) return { data: { attributes: { ohlcv_list: path.includes('EmptyMint') ? [] : [[Date.parse(time) / 1000, 0.5, 0.6, 0.4, 0.5, 20]] } } };
    throw new Error('Unsupported synthetic endpoint');
  }, rpc: async () => ({ result: { meta: { err: null, fee: 0, preTokenBalances: [], postTokenBalances: [{ mint: 'SyntheticTradeMint', owner: '22222222222222222222222222222222', uiTokenAmount: { amount: '12', decimals: 0 } }] }, transaction: { message: { accountKeys: [], instructions: [] } } } }) } as unknown as DataClient;
  return run({ method: 'v1', wallet: '22222222222222222222222222222222', from: extraction.from, to: extraction.to }, { extraction, http, progress });
}
