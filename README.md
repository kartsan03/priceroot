# PriceRoot

Should an accounting agent record an $829 quote? PriceRoot checks the unit and nearby Solana trades before a price enters the ledger.

Run `node examples/valuation.ts` with Node 22.18+ to [record one verified price](#watch-an-agent-decide-which-price-to-record) in a local ledger and CSV. Run it twice and the ledger still has one entry.

[Watch 81s demo](https://youtu.be/_-z64BaKc1o) · [Check the $829 quote](https://priceroot.cryptobebra.xyz/#live) · [Inspect the recorded response](web/runs/mcp_check_quote_sndk.json) · [Evidence ledger](docs/EVIDENCE_LEDGER.md)

![PriceRoot compares a recorded $829 quote with $103.66 per display unit](docs/img/quote.png)

Five Solana trades in two pools put SNDK at **$103.66 per display unit** within three seconds of the quote.
The agent saw **$829**. PriceRoot traced the gap to an eightfold unit conversion and returned `inconsistent`.
[Replay the valuation decision](https://priceroot.cryptobebra.xyz/#live) without a key or wallet.
Choose **$829** to hold the quote, **$103.66** to accept one valuation, or **Before coverage** to flag it for review.
The browser and [offline caller](examples/valuation.ts) use the [same decision rules](web/valuation.js). No trade is sent.

**Try breaking the evidence.** Open the [recorded quote](https://priceroot.cryptobebra.xyz/#live) and select
**$103.66**, then **Change one digit**. The digest fails and the agent rejects the row. Undo to restore it. The quote receipt is
separate from the [daily Solana memo](#verify-in-60-seconds).

| Retrospective comparison | Rows scored | PriceRoot median error | Hourly close |
|---|---:|---:|---:|
| [Ten runs through Dec 10](#the-measured-result) | 1,184 of 2,959 | 1.14% | 11.94% |
| [Dec 11 follow-up](docs/BENCHMARK.md#follow-up-validation-runs-dec-1113) | 517 of 982 | 0.31% | 3.92% |
| [Dec 12 follow-up](docs/BENCHMARK.md#follow-up-validation-runs-dec-1113) | 382 of 920 | 0.23% | 7.78% |
| [Dec 13 follow-up](docs/BENCHMARK.md#follow-up-validation-runs-dec-1113) | 408 of 691 | 0.29% | 4.97% |

Only matched rows with a market reference and both estimates count toward the medians. The [coverage table](docs/BENCHMARK.md) accounts for all 1,775 excluded observations in the ten-run comparison.
PriceRoot can also return a range or explain why it declined to quote.

## Watch an agent decide which price to record

The [CLI](examples/valuation.ts) runs the MCP handler against recorded CoinGecko responses. No key, wallet or install is needed.

```sh
node examples/valuation.ts
node examples/valuation.ts
node examples/valuation.ts --verify
cat out/valuation/valuations.csv
```

The agent holds **$829**, records **$103.66** at full precision and flags the date before coverage for review.
The second run prints `already recorded`. Each accepted receipt SHA-256 identifies one entry in
`out/valuation/ledger.jsonl`, with the original request, receipt and USD price per display unit.
The browser previews the decision. Only the CLI writes files.

**Check for edits.** The [ledger verifier](examples/ledger.ts) rechecks each receipt digest and request, reapplies the
3% tolerance and evidence rules, and compares the entire CSV against the rebuilt rows. Change a price in a scratch
copy and verification exits nonzero. The next write also stops. Keep the printed ledger hash separately and use
`--verify --expect <sha256>` to detect a rollback of both files. [CI](.github/workflows/ci.yml) pins the offline result.
Hashes cannot authenticate the issuer.

Add `--live` to query `https://priceroot.cryptobebra.xyz/mcp` for the same historical inputs.
Failures never fall back to recordings. Use `--live --verify` to check `out/valuation-live/` offline.
A newly issued receipt can have a new digest even for the same historical quote.

## Connect an agent

Endpoint: `https://priceroot.cryptobebra.xyz/mcp` (stateless streamable HTTP JSON-RPC, protocols `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`; server-capped CoinGecko calls, no client key). [Method](https://priceroot.cryptobebra.xyz/app.html#/method).

![PriceRoot interactive quote check and MCP connection box](docs/img/quote-check.png)

```sh
# Claude Code (remote)
claude mcp add --transport http priceroot https://priceroot.cryptobebra.xyz/mcp
# Local stdio, from the repo root (reads COINGECKO_API_KEY from .env for live prices)
claude mcp add priceroot -- node --env-file-if-exists=.env src/mcp.ts
```

Cursor / MCP JSON: `{ "mcpServers": { "priceroot": { "url": "https://priceroot.cryptobebra.xyz/mcp" } } }`

**From a separate agent.** [examples/mcp_client.ts](examples/mcp_client.ts) runs the stock MCP TypeScript SDK client against the hosted endpoint. It holds the $829 quote, records $103.66 in a CSV, then retries the call without adding a second row. Every call returns a receipt with a new digest, so the CSV is keyed on mint and quoted second. Only this example needs the install; `package.json` keeps zero dependencies.

```sh
npm install --no-save @modelcontextprotocol/sdk@1.32.2
node examples/mcp_client.ts
cat out/mcp-client/valuations.csv
```

| Tool | What it does |
|---|---|
| `defensible_price(mint, time)` | CoinGecko trade-backed price at that second, range, or refusal with cause |
| `check_quote(mint, time, price_usd)` | Checks a quote against nearby trades and diagnoses wrong unit or idle pool |
| `recover_swap(signature)` | Reads a mainnet Solana swap and prices it at its block time, from the nearest trades or from the swap's other leg (with the interpolation window stated), plus a Koinly CSV row |
| `verify_daily_proof(day?)` | Rehashes the newest sealed daily pack against its Solana memo |

Try: *"Verify the latest available daily proof on Solana, then recover the USD price of swap `3SoP4d2sx7xTnRGebyPm4yGoS2y5m6U3Ak6p5832gcaKRWHCgEipRsvybTR4MGqZ5C665fg7SKcJmE16jqeHfEYP`."*

## Verify in 60 seconds

Node 22.18+; no API keys, no `npm install`.

| Check | Run | Expect |
|---|---|---|
| Dec 5 evaluation pack | `node src/evalpack.ts --check eval/pack_1205` | `Evaluation pack verified.` |
| Pooled benchmark | `node src/pooled.ts --check` | `Pooled benchmark verified: 1,184 rows, …` |
| Predeclared wallet seal | `node src/seal.ts verify eval/seals.json eval/predeclared/universe_v1.json` | `PASS` (offline check vs `eval/seals.json`; `--tamper`: `TAMPER_DETECTED`, exit 1; for on-chain check open `/app.html#/seal`) |
| Newest watchlist pack (Dec 13, 38/38) | `sha256sum web/runs/daily/pack-2026-12-13.json` | `bf0bfd4c…cc01c50` ([Solana memo](https://solscan.io/tx/6796731AY849osgqLEAco3tR6whpA28xkEQsVTuLXoCdo9tX93BnwBRctfhWKrDxs7CyC87ZBRnwDP6NKJd5u4R9)) |
| Offline suite | `npm test` | 0 fail, 0 skipped |
| Seal check & MCP locally | `node src/server.ts`, open `/app.html#/seal` or POST `/mcp` (`tools/list`) | `match` / 4 tools + `/api/actions/seal` Blink |

## Who it is for

Built for agents that keep books — treasury, accounting and tax agents that must not record a wrong price; the same check works before a trade. Also used by Solana traders and bookkeepers filing via tools like Koinly when airdrops, token-to-token swaps, and launch buys show `$0`. Input: wallet + dates, tx signature, CSV row, mint, or quote (`"<mint> at $829"` or `"SNDK at $829"`, which offers candidate mints if a ticker is shared). Output: sourced price, range, or refusal + Koinly custom-price CSV.

## The measured result

![PriceRoot sealed benchmark: 1.14% median error vs 11.9% hourly close across 1,184 rows](docs/img/benchmark.png)

**1,184 matched wallet-event rows across 1,101 transactions, from 108 wallets**, pooled row by row across ten sealed runs through Dec 10 (2 sealed batches + 8 fresh-wallet runs, Dec 5–10; every wallet list sealed on Solana beforehand):

| Pooled, 1,184 rows | Agent | Naive (hourly close) |
|---|---|---|
| Median error | **1.14%** | 11.9% |
| Prices more than 20% off | **1.69%** (20 rows) | 37.2% (441 rows) |
| 95% interval of that median (resampling 307 tokens) | 0.76% to 1.62% | 8.59% to 15.85% |

The 108 contributing wallets come from (14 from the first sealed batch, 6 from the second, 88 picked fresh): the first sealed batch predeclared 28 wallets before the run (below), and 14 of them contributed matched rows; the second predeclared 12, and 6 contributed. The daily proof is a separate 38-wallet watchlist. `node src/pooled.ts --check` recomputes every figure from committed rows.

**Coverage:** Of 2,959 held-out rows, 1,846 fell outside the launch window (`1,780` points, `17` ranges, `49` refusals); `1,256` points had a market reference and `1,184` also had an hourly close ([docs/BENCHMARK.md](docs/BENCHMARK.md)).

### First sealed run (28 predeclared wallets, 2026-05-15 to 2026-12-05)

Wallet list sealed before data fetch ([tx](https://solscan.io/tx/4Db4VfqgZZX38tZBvDiXhybR9rSEM7v9cfqvE43CvmowaheyX3K5uptktaiVBGdwGBqkAj9oGN8Emh6QdGS3KF8j)); results sealed after ([tx](https://solscan.io/tx/4P1jDgZJGiJjBDCT9FJuN8oDDUxoznRmSQZgF68526JAKtfFyKpHky1ev56tZ8a8ZNbAywgGeNuLs6rpEPEi6s3D)). Held-out hides each trade and ±2 s neighbors (excluding launch seconds).

| Sealed run, 28 wallets | Agent | Naive (hourly close) |
|---|---|---|
| Same 106 held-out trades: median error | **1.51%** | 11.7% |
| Same 106: prices more than 20% off | **0.94%** | 34.0% |
| 95% interval (50 tokens) | 1.01% to 2.26% | 4.60% to 20.78% |
| All 135 scored held-outs / $1+ $0 rows priced | 1.48% / 365 of 382 (95.5%) | |

- **Second universe (12 airdrop wallets):** 253 rows, 84.2% priced, median 2.14% (n 104); 2.03% vs naive 21.4% on 75 paired rows.
- **What failed:** Five wallets hit dust-transfer parse errors in the sealed run. Post-hoc fixed rerun (sealed separately): 28 of 28 wallets, 494 rows, median 1.17% (n 169).

## What it catches & how it works

| Case | What is going on | Naive / agent |
|---|---|---|
| Token-2022 scaled amounts (SNDK) | 6 of 7 pools quote per raw unit, 1 per display unit (8× multiplier) | 7.931x (Dec 4 CSV row; 7.997x on the $829 quote) |
| Quote from idle pool (`4B8C…pump`) | $26,100 reserve, $0 24h volume | 34.48x (`check_quote`: 33.8x) |
| Launch-second buy | Deployer pays a non-market price | 150.4x |
| Unindexed airdrop / ticker-only CSV | 404 checked vs listed coins; ticker matched by amount & time (11 right, 0 wrong, 5 refused on 16 rows) | refused / matched |

Loop per row: **classify** via Solana RPC -> **price in order** (exact tx hash, swap counter-leg, nearest trades ±60 s up to ±30 min excluding own trade, candle range, else refuse). For messy input an optional LLM plans up to six tool calls while deterministic rules validate every figure; without a model key a fixed planner runs the same tools.

## How CoinGecko API is used

Every price carries an inline **Data provided by CoinGecko** (pools: GeckoTerminal) credit with endpoint, fetch time, and row count. Edge cases handled: mixed raw/display pool units normalized via Token-2022 multiplier before taking medians; thin pools (`<3` trades in ±30 min) refused with last candle date; unindexed 404s checked against same-symbol listed coins; idle-pool quotes traced to source.

| Endpoint | Used for |
|---|---|
| `/onchain/networks/solana/wallets/{wallet}/trades`, `/transfers` | Finding `$0` rows |
| `/onchain/networks/solana/tokens/{mint}/info`, `/pools` (all pages) | Index status, idle pools, price unit per pool |
| `/onchain/networks/solana/tokens/{mint}/trades/range`, `/pools/{pool}/trades/range` | Exact & nearest trades, market truth |
| `/onchain/networks/solana/tokens/{mint}/ohlcv/{minute,hour}`, `/pools/{pool}/ohlcv/...` | Candle ranges, naive baseline |
| `/onchain/search/pools`, `/coins/list?include_platform=true`, `/coins/{id}/market_chart/range` | Ticker candidates, lookalikes, counter-leg anchor |
| `/onchain/networks/solana/trending_pools`, `/tokens/{mint}/top_traders`, `/pools/{pool}/liquidity_events` | Rule-based wallet selection |

## How Solana is used

- **Reads:** `getTransaction` (swap classification, own fill, launch co-signers, pasted tx) and `getAccountInfo` (Token-2022 display multiplier + scheduled changes).
- **Writes:** Memo commitments from the agent's keypair before and after runs ([account on Solscan](https://solscan.io/account/EK6yHj9snddYte8WLrd1tcNgvvEfmAopcPtQMowzhRoT)). The browser (`/app.html#/seal`) and `verify_daily_proof` rehash served files against Solana mainnet memos; `node src/seal.ts verify` checks files offline against local seal records (`eval/seals.json`).
- **Solana Action (Blink):** `/actions.json` and `/api/actions/seal` return an unsigned Memo transaction (`priceroot:v1:attest:`) repeating the newest pack SHA-256.

## Scheduled runs & stress tests

The agent ran unattended from Dec 4 to Dec 14: a cron job priced the 38-wallet watchlist each morning and sealed the result on Solana before anyone saw it (the daily crons are paused during judging so every mainnet memo matches a published pack). From Dec 4 to Dec 14 it wrote 43 Memo seals from one keypair, all confirmed; every sealed pack in `eval/sched/` and validation summary in `eval/validation/` hashes to its memo (open `/app.html#/seal` or call `verify_daily_proof`). Daily 38-wallet watchlist + pre-sealed fresh runs grew to 32 under [rule 3](eval/fresh/pick_r3.py) and 48 under [rule 4](eval/fresh/pick_r4.py); full history in [docs/EVIDENCE_LEDGER.md](docs/EVIDENCE_LEDGER.md), [eval/runs/ledger.jsonl](eval/runs/ledger.jsonl), and [eval/fresh/ledger.jsonl](eval/fresh/ledger.jsonl).

| Run (data day) | Wallets | Priced / Refused / Benchmark | Seal |
|---|---|---|---|
| Watchlist · Dec 6 / Dec 7 | 38/38 · 38/38 | 69/37 · 49/39 | [3nB3hTpJ](https://solscan.io/tx/3nB3hTpJ3Mp8vxHEWdyVRfDWSSuhieMDbQBe46ErK5hhT29in4jay8TmT4QG6inwFjLFkNotYFJfHi1NH7pVF5fL) · [2ABUdbcU](https://solscan.io/tx/2ABUdbcUZWGq2JEQj9J3V5rH5p9zvuKUS5x9V3Y2s6gcJVaEtDBaK6tHosPQYf38ksrEkkVkZagLJAZcUsy9fYw5) |
| Fresh · Dec 6 / Dec 8 (r3) | 8/8 · 32/32 | 1.80% vs 18.95% (41) · 2.77% vs 13.09% (165) | [4HfNyXDh](https://solscan.io/tx/4HfNyXDhoAxTevC4k1JA9h3joaehxxsyWYDXcSFhCvWxvkhuCyn9ycD69zcdX2pfj7hRq2DvbPTTWJeCwf4FnXj8) · [5bwYEpbn](https://solscan.io/tx/5bwYEpbn7uv5SmbM28sVetY9PbhhpRxf4Vxii38Z4HLi7f419rpkmua53QEAdPZrvN3rVgfeNxWtyGzFZnJGndKJ) |
| Fresh · Dec 9 / Dec 10 (resumed) | 32/32 · 47/48 | 469/246 · 501/182 | [663j7LdC](https://solscan.io/tx/663j7LdCsfw6V7PPHfSmuP3XHtjEi3b3QL2WpB779ET7zZtynhNaoQTdWVZtcRDmHDjyVcTiERyryKBm32QAyQSw) · [4VrT6df8](https://solscan.io/tx/4VrT6df8uvotfTbupw2Rbp7LWEJAnmTQUzzeuMz3sd9PwKdBpCXZitx1xCx9K94spkSecUQGZnLcNMiHRiY4R1eP) |

- **Planted wrong quotes** (`eval/controls_1205/`): wrong display unit and wrong pool flagged `442/442` each; +25% flagged `437/442`.
- **Before-only** (`eval/before_only_1205/`): `2.34%` median vs `1.43%` (133 rows). **Independent on-chain fill truth:** `3.10%` median and `7.6%` >20% off vs naive `11.25%` and `37.9%` (145 rows).
- **Hard inputs** (`test/hard-inputs.test.ts`): 18 adversarial rows, 0 confident wrong prices. **Model runs** (`eval/agent_1206/`): 20/20 messy ticker rows priced on the right token vs 0/20 rules-only.

## Local setup, limits & license

Node 22.18+. Offline checks need no credentials. For live requests, copy [.env.example](.env.example) to `.env`, set server-side `COINGECKO_API_KEY` and `SOLANA_RPC_URL`, then run `npm run web` (`http://localhost:3000`) or CLI (`node --env-file=.env src/cli.ts --wallet <addr> --from YYYY-MM-DD --to YYYY-MM-DD --out out/w`).

![PriceRoot landing page with quote and swap tools](docs/img/landing.png)

- **Built during the hackathon:** Started Dec 4, 2026 from a Dec 2 prototype; pricing engine, sealed batches, MCP tools, receipt verifier, and paired benchmark were built during the event. PriceRoot was called Unpriced until Dec 12, so every seal from its keypair (`EK6yHj9snddYte8WLrd1tcNgvvEfmAopcPtQMowzhRoT`) uses the memo prefix `unpriced:v1`. The first seal, the wallet list for the first benchmark, landed on Dec 4 at 15:12 UTC ([`4Db4Vfqg…`](https://solscan.io/tx/4Db4VfqgZZX38tZBvDiXhybR9rSEM7v9cfqvE43CvmowaheyX3K5uptktaiVBGdwGBqkAj9oGN8Emh6QdGS3KF8j)). These seals are dated proof of the work before this repository's Dec 12 export.
- **Limits:** No on-chain coverage before ~May 2026 (except counter-leg swaps); launch seconds refused; up to 40 largest rows per wallet in batches; recorded API responses for the 7 demo cases ship as test fixtures so the offline replay needs no key (bulk run payloads are not redistributed); prices and evidence only (not tax advice).

Data: [CoinGecko API](https://www.coingecko.com/en/api) · pools via GeckoTerminal. MIT License ([LICENSE](LICENSE)) · [Source history and evidence](PROVENANCE.md)
