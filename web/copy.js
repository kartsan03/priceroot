// Labels and one-line explanations shared by all three screens.
export const copy = {
  batch_cause: {
    pool_not_in_index: ['Pool not on first page', "Method v1 reads only the first page of a token's pools; these rows' pools are on later pages"],
  },
  category: {
    unsolicited_receipt: ['Incoming airdrop', 'Tokens arrived without the wallet sending anything'],
    swap: ['Swap', 'The wallet traded one token for another'],
    unknown: ['Unclassified transfer', 'The transaction did not match a known pattern'],
  },
  check: {
    heldout_market_p50_max_pct_non_launch: ['Market median error', 'Market-comparable non-launch point rows'],
    heldout_n_min: ['Unseen trades with a market price', 'Market-comparable non-launch point rows'],
    material_exceptions_min: ['Material rows', 'Material investigated rows'],
    priced_tier_1_2_share_min: ['Priced from direct trades', 'Material investigated rows'],
    'every wallet complete': ['Every wallet complete', 'Every wallet has complete or no-exceptions status'],
  },
  cause: {
    pre_coverage: ['Pre coverage', 'The event predates available onchain price history.'],
    not_indexed: ['Not indexed', 'CoinGecko does not index this mint.'],
    launch_window: ['Launch window', 'The market changes too quickly around launch to establish one price.'],
    no_market: ['No market', 'No pools, nearby trades or covering candle establish a market price.'],
    thin_evidence: ['Thin evidence', 'Available trades and candles do not support a defensible price.'],
    evidence_unavailable: ['Evidence unavailable', 'A required evidence request could not be completed.'],
    no_api_key: ['No CoinGecko key', 'This server has no CoinGecko key; the hosted site does.'],
    ambiguous_input: ['Ambiguous input', 'The input does not identify one asset and event unambiguously.'],
    scaled_unit_ambiguous: ['Ambiguous price units', 'Raw and UI token units cannot be separated reliably.'],
    scaled_amount: ['Scaled amount', 'The token uses a multiplier between raw and UI units.'],
    pool_list_incomplete: ['Pool list incomplete', 'The pool listing is incomplete, so absence from it is inconclusive.'],
    pool_not_in_index: ['Pool not in index', 'Event trades reference a pool missing from the current pool listing.'],
    suspect_pool: ['Suspect pool', 'An anomalous pool was excluded from the price evidence.'],
    unit_unresolved: ['Unresolved units', 'Trades from pools with unresolved price units were excluded.'],
    normal: ['Normal', 'The event is outside launch and pre-coverage classes.'],
  },
  tier: {
    exact_trade: ['Exact trade', 'The price comes from the wallet’s recorded trade.'],
    counter_leg: ['Counter leg', 'The transaction’s counter asset establishes the token’s own-fill price.'],
    nearest_trades: ['Nearest trades', 'The price is a validated median of nearby trades, excluding the wallet’s transaction.'],
    candle_range: ['Candle range', 'A covering candle establishes an estimated range rather than a point price.'],
    could_not_determine: ['Could not determine', 'The available evidence does not establish a defensible price.'],
  },
  quote: {
    scaled_unit: ['Scaled unit', 'The quote matches a raw-to-UI unit multiplier.'],
    pool_price: ['Pool price', 'The quote matches a pool’s current reported price at fetch time, which may differ from its event price.'],
    launch_window: ['Launch window', 'The quote matches an observed price during the launch window.'],
    stale: ['Stale', 'The quote matches an observed candle close from an earlier day.'],
  },
};
export const label = (group, key) => copy[group]?.[key]?.[0] ?? String(key ?? '').replaceAll('_', ' ');
export const tooltip = (group, key) => copy[group]?.[key]?.[1] ?? '';
