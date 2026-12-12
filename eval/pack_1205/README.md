# Published evaluation pack

Recompute without an API key or raw responses:

`node src/evalpack.ts --check eval/pack_1205`

Rebuild from the private derived batch outputs: `node src/evalpack.ts --build --input <batch directory> --out eval/pack_1205`. Optional `--before-only <before_only.jsonl>`; otherwise joins before_only.jsonl in the output directory. Build validates every count and held-out summary against each saved summary.json. No raw API bodies are published. Four run partitions stay separate: sealed/v1, sealed/v2, post_hoc/v1, post_hoc/v2.

rows.csv has one row per wallet and held-out event per run. Empty numeric fields mean unavailable, never zero or an imputed price. Duplicate events across wallets remain wallet observations; runner evidence is reused by event id. Paired comparisons require both point estimates and the respective truth, and exclude launch_window. Missing market truth does not exclude onchain scoring. Range/refusal rows remain in the denominator funnel but have no point error. Unpaired scores preserve the original headlines. Own fill and onchain fill are different references.

Column dictionary:

- run, universe: sealed or post_hoc, and v1 traders/LPs or v2 airdrop recipients (universe version, not tier method version).
- wallet, mint, event_id, tx_hash, event_time, kind: public row identity; event_time is UTC ISO. amount and counterparty preserve legitimate held-out inputs for replay.
- cause_class: original held-out class; agent_tier, agent_result_type: saved decision (point, range, refusal).
- agent_price_usd: accepted point per token; agent_low_usd, agent_high_usd: range bounds. refusal_cause: named cause for refusal.
- naive_price_usd: token hourly closing price; market_truth_usd: median other trades within ±2 seconds, excluding own transaction; market_trade_count: supporting trades; market_truth_source: endpoint paths and queries with credential parameters removed.
- own_fill_usd: original wallet trade truth; onchain_fill_usd: independent balance-change fill, counter asset priced from coin history.
- excluded_reason: launch_second first, then no_market_truth, else none. Applies to market scoring only.
- agent_market_error_pct: abs(agent − market)/market ×100 (original eval arithmetic); naive_market_error_pct and *_onchain_error_pct: abs(price/truth −1) ×100 (baseline/counter arithmetic).
- agent_before_only_price_usd, agent_before_only_error_pct: optional runner point and market error; blank until a score exists. Before-only pairing uses rows where both estimates and market truth exist.

flow.csv is long-form: run, universe, wallet, metric, value. Empty wallet is the run total; other entries are wallet counts/sums. Wallet totals are checked against run totals. Unknown discovery contributes zero and is separately counted. Discovered → investigated (largest indicative values first, cap 40) → by_tier and refusals_by_cause → material_count (≥$1) → material_priced_tier_1_2. Indicative USD is sizing evidence, not a price. Heldout → launch_second_excluded → non_launch → priced/refused/range → with_market_truth (all outcomes) and each outcome with truth. The published counts cannot independently prove sort order or the discovery census without private source data.

method.* flow metrics preserve declared caps, thresholds and the separate ticker-identity table from the committed aggregate. Ticker counts, calls and cost are aggregate metadata, not held-out observations; this pack does not independently reconstruct the ticker experiment from raw cases.

summary.json is derived only from these two CSVs using src/eval.ts percentiles and summary functions. It contains original headlines, unpaired and paired tails, mint/wallet bootstrap intervals and per-cause/per-wallet tables. tables.md is its readable view. shares are fractions, errors and intervals are percentages. Bootstrap uses a seeded LCG (1205), 2,000 samples of clusters with replacement, and interpolated percentiles, retaining all observations in a sampled cluster.

claims.json records shown text, a formula (run|summary path, optionally ratio|format|suffix), computed value and reproduces. records_reproduce isolates arithmetic. README claims must also appear verbatim in the repo README.md; method-screen claims are checked against the records only. Check also detects removed claims and changed derived errors. Repo README.md is never rewritten. Calendar dates, hashes and method constants are identifiers/metadata, not measured outcomes.

Additional scores (coordinator runs with COINGECKO_API_KEY and SOLANA_RPC_URL exported):

`COINGECKO_CALL_CAP=20000 node src/live_eval.ts --rows eval/pack_1205/rows.csv --out eval/before_only_1205 --record /tmp/sol8_tmp/before_record`

`COINGECKO_CALL_CAP=20000 node src/controls.ts --rows eval/pack_1205/rows.csv --out eval/controls_1205 --record /tmp/sol8_tmp/controls_record`

Rerun either command to resume. --limit N limits newly scored event ids; replace --record with --fixtures to replay offline. Raw recording/cache files remain in the record directory; output JSONL/Markdown contains derived values only. Keep the recordings private. The before-only runner restricts trades and unit anchors to strictly before event minus two seconds, excludes own transaction, uses v2 checks and skips event candles/current untraded-pool prices. Historical availability of pool metadata/account configuration is not reconstructed. The control runner uses the existing ±3% point tolerance; x1.25 is the requested planted quote, not a change to that tolerance. Unavailable evidence stays unavailable.

Join a completed before-only run: `node src/evalpack.ts --build --before-only eval/before_only_1205/before_only.jsonl`, then rerun --check. Regenerate the method data with `node src/pack.ts --batch eval/batch_1205/manifest.json --site web/runs`.
