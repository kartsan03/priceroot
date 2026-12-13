# PriceRoot

Should an accounting agent record an $829 quote? PriceRoot checks the unit and nearby Solana trades before a price enters the ledger.

Run `node examples/valuation.ts` with Node 22.18+ to replay three decisions offline. Only one writes a dry-run row.

[Check the $829 quote](https://priceroot.cryptobebra.xyz/#live) · [Inspect the recorded response](web/runs/mcp_check_quote_sndk.json) · [Evidence ledger](docs/EVIDENCE_LEDGER.md)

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
| [Dec 11 follow-up](docs/BENCHMARK.md#dec-11-follow-up) | 517 of 982 | 0.31% | 3.92% |

Only matched rows with a market reference and both estimates count toward the medians. The [coverage table](docs/BENCHMARK.md) accounts for all 1,775 excluded observations in the ten-run comparison.
PriceRoot can also return a range or explain why it declined to quote.

## Watch an agent decide which price to record

Run `node examples/valuation.ts` with Node 22.18+ from the repository root. No key, wallet or install needed.
The [caller](examples/valuation.ts) runs the MCP handler offline against recorded CoinGecko responses.
It holds the $829 quote, accepts a $103.66 test quote and sends a date outside coverage for review.
Only one valuation row reaches the in-memory ledger. No trades are sent.

For a live comparison, run `node examples/valuation.ts --live`. This makes three sequential HTTPS calls to
the hosted `check_quote` tool for the same historical inputs. No wallet or local key is needed. A failed
lookup goes to review and sets a nonzero exit code. The live path never substitutes the recording.

The caller checks the receipt digest and the requested mint, time, quote and display unit.
Before accepting a point, it recomputes the quote-to-price ratio and checks the 3% tolerance.
For nearby trades, it also requires a window centered on the requested second, a pool and at least three distinct transaction IDs.
It rejects missing or stale evidence even if the digest was recomputed. Freshness here is relative to the historical
question. The receipt lists transaction IDs, so checking individual trade times still requires the source data.
Run `node --test --experimental-test-isolation=none test/valuation.test.ts` to reproduce the rejection cases.
A range, refusal or timeout leaves the ledger unchanged. A digest detects edits but cannot establish who supplied the data.

## Connect an agent

Use `https://priceroot.cryptobebra.xyz/mcp` with an HTTP MCP client. Start with `check_quote` to compare a quote with nearby trades.
The other tools are `defensible_price`, `recover_swap` and `verify_daily_proof`. [Explore the method](https://priceroot.cryptobebra.xyz/app.html#/method).

![The recorded SNDK quote is inconsistent with the $103.66 price per display unit](docs/img/quote-check.png)

## Verify in 60 seconds

Node 22.18 or later; no API keys, no `npm install`.

| Check | Run | Expect |
|---|---|---|
| December 5 evaluation pack | `node src/evalpack.ts --check eval/pack_1205` | `Evaluation pack verified.` |
| Pooled benchmark | `node src/pooled.ts --check` | `Pooled benchmark verified: 1,184 rows, …` |
| Wallets sealed before any data | `node src/seal.ts verify eval/seals.json eval/predeclared/universe_v1.json` | `PASS`; add `--tamper`: `TAMPER_DETECTED`, exit 1 |
| Latest bundled watchlist pack, 38 of 38 wallets | `sha256sum web/runs/daily/pack-2026-12-07.json` | `1bf87f89…0347d09d`, as in its [Solana memo](https://solscan.io/tx/2ABUdbcUZWGq2JEQj9J3V5rH5p9zvuKUS5x9V3Y2s6gcJVaEtDBaK6tHosPQYf38ksrEkkVkZagLJAZcUsy9fYw5) and `eval/runs/ledger.jsonl` |
| Offline suite | `npm test` | 0 fail, 0 skipped |
| Seal check in a browser | `node src/server.ts`, then `localhost:3000/app.html#/seal` | `match`; **Change one digit** gives `mismatch` |
| Agent tools (MCP) | `curl -s localhost:3000/mcp -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'` | `defensible_price`, `check_quote`, `recover_swap`, `verify_daily_proof` |
| Solana Action (Blink) | `curl -s localhost:3000/api/actions/seal` | An attest action for that pack |

### Configure an MCP client

`/mcp` is a stateless streamable HTTP endpoint (JSON-RPC over POST, protocol `2025-03-26`, also `2025-06-18` and
`2024-11-05`). No key needed; CoinGecko calls per request are capped on the server.

Claude Code, remote:

```
claude mcp add --transport http priceroot https://priceroot.cryptobebra.xyz/mcp
```

Cursor or any MCP JSON config:

```
{ "mcpServers": { "priceroot": { "url": "https://priceroot.cryptobebra.xyz/mcp" } } }
```

Local stdio, from a clone (set `COINGECKO_API_KEY` for live prices):

```
claude mcp add priceroot -- node src/mcp.ts
```

Four tools:

| Tool | What it does |
|---|---|
| `defensible_price(mint, time)` | A price backed by CoinGecko trades at that second, or a refusal with its cause |
| `check_quote(mint, time, price_usd)` | Says whether a quote is consistent with the market and where a wrong one came from |
| `recover_swap(signature)` | Reads a Solana swap from mainnet and recovers its exact-second USD price, with a Koinly CSV line |
| `verify_daily_proof(day?)` | Rehashes the newest sealed daily pack and compares it with its Solana memo |

Try asking: *"Verify the latest available daily proof on Solana, then recover the USD price of this swap."*

```text
3SoP4d2sx7xTnRGebyPm4yGoS2y5m6U3Ak6p5832gcaKRWHCgEipRsvybTR4MGqZ5C665fg7SKcJmE16jqeHfEYP
```

## Who it is for

Solana traders who file through a tax tool like Koinly, and their bookkeepers, when airdrops, token-to-token swaps
and launch buys come back at $0. Other agents use the same checks to test a quote.

Input: a wallet and dates, a transaction, a CSV row, a mint, or a quote ("SNDK at $829").
Output: a sourced price, a range, or a refusal with its cause; a Koinly custom-price CSV.

## The measured result

**1,184 matched wallet-event rows across 1,101 transactions, from 108 wallets**, pooled row by row from ten sealed runs through Dec 10:
2 sealed batches and 8 fresh-wallet runs (data days Dec 5 to Dec 10). Each wallet list was sealed on Solana before its run.

| Pooled, 1,184 rows | Agent | Naive (hourly close) |
|---|---|---|
| Median error | **1.14%** | 11.9% |
| Prices more than 20% off | **1.69%** (20 rows) | 37.2% (441 rows) |
| 95% interval of that median (resampling 307 tokens) | 0.76% to 1.62% | 8.59% to 15.85% |

The **benchmark** pools the 108 wallets that contributed matched rows
(14 from the first sealed batch, 6 from the second, 88 picked fresh). The **first sealed batch** predeclared 28 wallets
before the run (below), and 14 of them contributed matched rows; the second predeclared 12, and 6 contributed. The
**daily proof** is a separate watchlist of 38 wallets.

The medians are taken over the pooled rows, never averaged across runs; `node src/pooled.ts --check` rebuilds them
from the committed rows. On the fresh-wallet days the hourly close was scored after each run, on the same rows.

**Coverage.** Of 2,959 held-out rows, 1,846 fell outside the launch window. PriceRoot returned
1,780 point estimates, 17 ranges and 49 refusals on those rows. Of 1,256 points with a market
reference, 1,184 also had an hourly close. These errors apply to that matched subset.
[Coverage and the Dec 10 recovery](docs/BENCHMARK.md) explain the missing rows and the partial run.

### The first sealed run

Before collecting any data I chose **28 public wallets** by a written rule (top traders and early liquidity providers
of trending Solana pools) and sealed the list's hash on Solana
([transaction](https://solscan.io/tx/4Db4VfqgZZX38tZBvDiXhybR9rSEM7v9cfqvE43CvmowaheyX3K5uptktaiVBGdwGBqkAj9oGN8Emh6QdGS3KF8j)).
The agent then priced every wallet from 2026-05-15 to 2026-12-05, and that result was sealed too
([transaction](https://solscan.io/tx/4P1jDgZJGiJjBDCT9FJuN8oDDUxoznRmSQZgF68526JAKtfFyKpHky1ev56tZ8a8ZNbAywgGeNuLs6rpEPEi6s3D)).

| Sealed run, 28 wallets | Agent | Naive (hourly close) |
|---|---|---|
| Same 106 held-out trades: median error | **1.51%** | 11.7% |
| Same 106: prices more than 20% off | **0.94%** | 34.0% |
| 95% interval of that median (resampling 50 tokens) | 1.01% to 2.26% | 4.60% to 20.78% |
| All 135 scored held-outs: median error | 1.48% | |
| $0 rows worth $1+ priced from trades | 365 of 382 (95.5%) | |

- **Held-out:** hide a trade and every trade within 2 seconds of it, let the agent estimate it, and score against the
  median of the other trades in those 2 seconds. Launch seconds are left out.
- **Second universe:** 12 airdrop recipients, sealed the same way: 253 rows, 84.2% priced from trades, median 2.14%
  (n 104); 2.03% against naive 21.4% on the same 75 rows.
- **What did not go to plan:** Five wallets stopped on dust transfers my parser rejected. The headline is the run as
  sealed; the fixed rerun is sealed separately as post-hoc: 28 of 28 wallets, 494 rows, median 1.17% (n 169).

## What it catches

| Case | What is going on | Naive / agent |
|---|---|---|
| Token-2022 scaled amounts (SNDK) | Six of seven pools quote per raw unit, one per display unit; the multiplier is 8 | 7.931x |
| Quote copied from an idle pool | The quote matches a pool with $26,100 reserve and $0 volume in 24 h | 34.48x |
| Buy in the launch second | The deployer pays a price nobody else gets in that second | 150.4x |
| Airdrop CoinGecko does not index | Token info 404, checked against same-symbol listed coins | refused: not indexed |
| CSV row with only a ticker | The ticker names several tokens | priced after matching amount and time to one trade |

On 16 ticker-only rows the first search hit was wrong 8 times; matching amount and time gave 11 right, 0 wrong, 5 refused.

## How it works

One loop per row: **classify, plan, gather, cross-check, decide**.

- **Classify** the transaction over Solana RPC: swap, airdrop, LP, transfer, mint.
- **Prices, in order:** the exact trade by transaction hash; the other side of the wallet's own swap at block time;
  the nearest trades (±60 s, widened to ±30 min at most, own trade excluded, with a spread limit); a candle range,
  never a point. Otherwise a refusal.
- **The model reads, the rules decide.** For messy input a language model picks the next tool, within six calls; a
  validator runs any check it skipped. Without a model key a fixed planner runs the same tools.

## How CoinGecko API is used

Every price and benchmark on the page carries an inline **Data provided by CoinGecko** credit (pools: GeckoTerminal)
and keeps its endpoint (key removed), fetch time and row count.

**API edge cases it handles:**
- **Pools in different units:** for a Token-2022 scaled token, six of seven pools quote per raw unit and one per
  display unit. Each pool's price is converted with the onchain multiplier before any median.
- **Thin pools at an exact second:** `trades/range` from ±60 s up to ±30 min, own trade left out. Under 3 usable
  trades it refuses and names the last candle's date.
- **Token info 404 and idle pools:** an unindexed mint is checked against same-symbol listed coins so a lookalike is
  never priced in its place; a quote copied from an idle pool's spot price is traced to that pool.

| Endpoint | Used for |
|---|---|
| `/onchain/networks/solana/wallets/{wallet}/trades`, `/transfers` | Finding $0 rows |
| `/onchain/networks/solana/tokens/{mint}/info` | Not indexed, coin id |
| `/onchain/networks/solana/tokens/{mint}/pools` (all pages) | Pool list, idle pools, price unit per pool |
| `/onchain/networks/solana/tokens/{mint}/trades/range`, `/pools/{pool}/trades/range` | Exact and nearest trades, market truth |
| `/onchain/networks/solana/tokens/{mint}/ohlcv/{minute,hour}`, `/pools/{pool}/ohlcv/...` | Candle ranges, naive baseline |
| `/onchain/search/pools` | Ticker candidates with reserve and volume |
| `/coins/list?include_platform=true` | Listed or not, same-symbol lookalikes |
| `/coins/{id}/market_chart/range` | The other side of a swap, display-unit anchor |
| `/onchain/networks/solana/trending_pools`, `/tokens/{mint}/top_traders`, `/pools/{pool}/liquidity_events` | Choosing wallets by a fixed rule |

## How Solana is used

- **Reads:** `getTransaction` (classification, the wallet's own fill, launch co-signers, any pasted signature) and
  `getAccountInfo` (the Token-2022 display multiplier and any scheduled change).
- **Writes:** Memo transactions from the agent's own keypair: each wallet list before any data is fetched, each run
  after it ends, each daily pack. All seals: [account on Solscan](https://solscan.io/account/EK6yHj9snddYte8WLrd1tcNgvvEfmAopcPtQMowzhRoT).
- **Verification** · The browser hashes the served file and can read the memo over Solana RPC. The offline command `node src/seal.ts verify` compares the file with the digest and memo text in the bundled ledger.
- **Solana Action (Blink):** `/actions.json` and `/api/actions/seal` return an unsigned Memo transaction repeating the
  newest pack's SHA-256. Any wallet can attest it; the server holds no key and sends nothing. Attest memos start
  `priceroot:v1:attest:`; the seal memos already on mainnet keep their original `v1` prefix, which the verifier reads.

## Scheduled runs

The daily watchlist has 38 wallets. Fresh runs use a separate selection rule and seal their
wallet list before collecting prices. The sample grew from up to 8 to 32 wallets under
[rule 3](eval/fresh/pick_r3.py), then to 48 under [rule 4](eval/fresh/pick_r4.py).
The [fresh run ledger](eval/fresh/ledger.jsonl) preserves the incomplete run and the recovered comparison.

| Run (data day) | Started (UTC) | Wallets | Rows investigated / priced / refused | Seal |
|---|---|---|---|---|
| Watchlist · Dec 6 | Dec 7 04:35, cron | 38 of 38 | 107 / 69 / 37 | [3nB3hTpJ](https://solscan.io/tx/3nB3hTpJ3Mp8vxHEWdyVRfDWSSuhieMDbQBe46ErK5hhT29in4jay8TmT4QG6inwFjLFkNotYFJfHi1NH7pVF5fL) |
| Fresh · Dec 6 | Dec 7 07:10, cron | 8 of 8 | 196 / 114 / 77 · 1.80% vs naive 18.95% (41 held-outs) | [4HfNyXDh](https://solscan.io/tx/4HfNyXDhoAxTevC4k1JA9h3joaehxxsyWYDXcSFhCvWxvkhuCyn9ycD69zcdX2pfj7hRq2DvbPTTWJeCwf4FnXj8) |
| Watchlist · Dec 7 | Dec 8 04:35, cron | 38 of 38 | 90 / 49 / 39 | [2ABUdbcU](https://solscan.io/tx/2ABUdbcUZWGq2JEQj9J3V5rH5p9zvuKUS5x9V3Y2s6gcJVaEtDBaK6tHosPQYf38ksrEkkVkZagLJAZcUsy9fYw5) |
| Fresh · Dec 7 | Dec 8 07:10, cron | 5 of 5 | 65 / 34 / 30 | [wtcxrzwu](https://solscan.io/tx/wtcxrzwuHdxNHQRAaGnCmBBYFKhXuTbcbaDRPASpBXvK4Zr5zeCmmof5oEP4JHwG8PZbCXYw589T989xMFM2TMv) |
| Fresh · Dec 8 | Dec 9 07:10, cron | 7 of 7 | 189 / 38 / 149 · 2.60% vs naive 27.74% (16 held-outs) | [2ywHmAtn](https://solscan.io/tx/2ywHmAtnCxXcvQLW9xpAek83DE1mBvjkPS3gJPf6NYZPMrv2xQRfBc8VrX9qASJvzdyBecy6JUYQ8noo6Fw1dwgs) |
| Fresh · Dec 8, rule r3 | Dec 9 15:38 | 32 of 32 | 521 / 375 / 137 · 2.77% vs naive 13.09% (165 held-outs) | [5bwYEpbn](https://solscan.io/tx/5bwYEpbn7uv5SmbM28sVetY9PbhhpRxf4Vxii38Z4HLi7f419rpkmua53QEAdPZrvN3rVgfeNxWtyGzFZnJGndKJ) |
| Fresh · Dec 9 | Dec 10 07:10 | 32 of 32 | 715 / 469 / 246 | [663j7LdC](https://solscan.io/tx/663j7LdCsfw6V7PPHfSmuP3XHtjEi3b3QL2WpB779ET7zZtynhNaoQTdWVZtcRDmHDjyVcTiERyryKBm32QAyQSw) |
| Fresh · Dec 10 | Dec 11 07:10, resumed | 47 of 48 | 684 / 501 / 182 | [4VrT6df8](https://solscan.io/tx/4VrT6df8uvotfTbupw2Rbp7LWEJAnmTQUzzeuMz3sd9PwKdBpCXZitx1xCx9K94spkSecUQGZnLcNMiHRiY4R1eP) |

**Watchlist recovery.** The first scheduled watchlist (data day Dec 5) finished 14 of 38 wallets: a three-minute
connection drop, logged as exit 0. It now records the real exit code and retries once; the 24 were rerun and sealed as
a recovery. Full history: [evidence ledger](docs/EVIDENCE_LEDGER.md).

## Price check for agent trades

Replay the [recorded decision](web/runs/mcp_check_quote_sndk.json) locally, or send this request to a running MCP endpoint for a fresh check of the same timestamp.

```sh
curl -sS https://priceroot.cryptobebra.xyz/mcp -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"check_quote","arguments":{"mint":"SNDKbwMUQvZhnLnxLduradgLHG5KrPuKwpnrkkGRhfH","time":"2026-12-04T17:00:00Z","price_usd":829}}}'
```

The recorded answer says `inconsistent`. The quote used the raw unit, about eight times the $103.66 display price. The browser checks the response digest locally. The daily report has its own separate Solana memo.

`check_quote(mint, time, price_usd)` over MCP (or "MINT at $PRICE on TIME" in the try-it box) returns a verdict and
the likely source:

| Quote | Verdict | Source found |
|---|---|---|
| SNDK at $829, 2026-12-04 17:00Z | inconsistent, 7.997x the market | `scaled_unit`: per display unit it is $103.66 |
| A pump.fun token (`4B8C…pump`) at $0.0008, 2026-12-04 16:00Z | inconsistent, 33.8x the market | `pool_price`: an idle pool with $26,100 reserve |

`defensible_price(mint, time)` returns a sourced price or a refusal with its cause. Receipts carry a SHA-256;
`node src/receipt.ts verify response.json` checks one.

## Stress tests

- **Planted wrong quotes** (`eval/controls_1205/`): on the 442 sealed rows that got a verdict, a wrong display unit and a
  wrong pool were flagged 442 of 442 each; 25% too high, 437 of 442.
- **Before-only** (`eval/before_only_1205/`): with trades strictly before the event, as a live agent sees them, the
  median error is 2.34% instead of 1.43% on the same 133 rows.
- **Independent truth:** against the wallet's own onchain fill, with no CoinGecko token data: 3.10% median and 7.6%
  of rows more than 20% off, against naive 11.25% and 37.9%, on 145 rows.
- **Hard inputs** (`test/hard-inputs.test.ts`): 18 rows built to trick it; none becomes a confident wrong price.
- **Model runs** (`eval/agent_1206/`): on 20 messy ticker rows the rules alone parse 0; with the model reading,
  20 are priced on the right token and none uses the planted $5.

## Local setup

Use Node 22.18 or newer. The offline checks run without credentials. For live requests, copy
[.env.example](.env.example) to `.env`, set the server-side CoinGecko key and RPC URL, then run
`npm run web` and open [localhost:3000](http://localhost:3000). Keep the key out of client code.

![PriceRoot landing page with quote and swap tools](docs/img/landing.png)

## Built during the hackathon

The original repository started Dec 4, 2026 from a Dec 2 prototype. The pricing engine, sealed wallet batches, MCP tools, receipt verifier
and paired evaluation were built during the event. [Run history](#scheduled-runs) documents incomplete batches and recovery.

## Try it

- **Live:** paste any Solana swap signature into the price checker, or pick a sample case. `/api/recover` reads
  it from mainnet and prices it with the server's CoinGecko key; the page rechecks the receipt's SHA-256.
- **Locally**, on live data:

```
COINGECKO_API_KEY=... SOLANA_RPC_URL=... node src/cli.ts --wallet <address> --from 2026-11-01 --to 2026-11-08 --out out/w
COINGECKO_API_KEY=... node src/cli.ts --ask "2026-11-20 14:06:38,RNLD,111"
```

## Limits

- Nothing before onchain coverage (about May 2026), except swaps whose other side prices them.
- A token's launch second has no single market price; those rows are refused, not scored.
- The batch investigates up to 40 rows per wallet, largest first; the rest are counted, not priced.
- Raw API responses are not published (API terms); sealed summaries and hashes are in `eval/`.
- Prices and evidence only. Not tax advice; no gains are computed.

Data: [CoinGecko API](https://www.coingecko.com/en/api) · pools via GeckoTerminal.

[Source history and evidence](PROVENANCE.md)
