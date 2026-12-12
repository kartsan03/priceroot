import type { DataClient } from '../http.ts';
import { classify } from '../classify.ts';
import { FixtureMiss } from '../fixtures.ts';
import { solscan } from '../types.ts';
import type { RecordRow } from '../types.ts';

export async function tx_details(http: DataClient, wallet: string, signature: string) {
  const source = solscan(signature);
  const evidence = () => {
    const response = http.evidence?.get(`solana:getTransaction:jsonParsed:v1:${signature}`);
    return response ? [{ url: source, fetched_at: response.fetched_at }] : [];
  };
  try {
    const data = await http.rpc(signature);
    return { ...classify(data, wallet), block_time: data?.result?.blockTime ?? null,
      token_programs: Object.fromEntries([...(data?.result?.meta?.preTokenBalances ?? []), ...(data?.result?.meta?.postTokenBalances ?? [])].map((b: any) => [b.mint, b.programId])), source_urls: [source], evidence: evidence() };
  } catch (error) {
    if (error instanceof FixtureMiss) throw error;
    return { ...classify(null, wallet), source_urls: [source], evidence: evidence() };
  }
}

export async function prior_contact(wallet: string, counterparty: string, before: string, transfers: RecordRow[], coverage: { from: string; to: string; complete: boolean }) {
  const matches = transfers.filter(({ attributes: a }) => Date.parse(a.block_timestamp) < Date.parse(before) &&
    ((a.from_address === counterparty && a.to_address === wallet) || (a.from_address === wallet && a.to_address === counterparty)));
  return { counterparty, received_before: matches.filter(r => r.attributes.from_address === counterparty).length,
    sent_before: matches.filter(r => r.attributes.to_address === counterparty).length, observed_contact: matches.length > 0,
    ownership_proven: false, coverage: { from: coverage.from, to: coverage.to, complete: coverage.complete, directions: 'incoming only' },
    note: 'Contact is not proof of ownership. No observation outside the fetched interval or outgoing history is implied.',
    source_urls: [...new Set(matches.slice(0, 10).flatMap(r => [solscan(r.attributes.tx_hash), r.source_url].filter(Boolean)))] };
}
