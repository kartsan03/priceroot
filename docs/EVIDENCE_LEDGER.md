# PriceRoot evidence ledger

## Local valuation ledger

The [offline example](../examples/valuation.ts) accepts one SNDK receipt with SHA-256
`6f89c49c2f8dae8a4fdac6f5118aa273fffc75bf16c19f3a02c351aa3e571e89`.
The recorded price is 103.65797778251907 USD per display unit. The [ledger tests](../test/ledger.test.ts)
cover duplicate posts, invalid evidence, interrupted writes, CSV edits and rollback against a saved digest.
The ledger and CSV are separate local files. An interrupted append can leave them out of sync.
Preserve both files and restore a verified pair before resuming. No valuation is published on chain.

## Dec 13 follow-up

The separate fresh-wallet run completed 48 of 48 wallets. Of 691 held-out events, 408 qualified for the
[paired comparison](../src/pooled.ts). Median error was 0.29% for PriceRoot and 4.97% for the hourly close.
The [wallet selection memo](https://solscan.io/tx/5b1VeynaGg9jSQVUF54UfLCfHnC73NboETNsx3BsnBGoBy3dASTooHia47umWpWuiCTFrUwdJQkRCvVGJpfKienT)
at slot 481321328 and [run summary memo](https://solscan.io/tx/4HrD2agiwoWizZ6ayt22wpYyA76jAyxftn5HDME2XaPEo98jQ5Uwg6omkdMv1s1w6aq9eELi9o58Rxnov1YrxLuC)
at slot 481333210 commit to the input selection and summary. The medians come from a separate comparison.
The Dec 13 rows are outside this checkout and the pooled benchmark.

## Earlier runs

See [benchmark coverage and recovery](BENCHMARK.md) for the later fresh runs through Dec 10. The following evidence describes the earlier revision.

The method revisions identify private runs. Use the [artifact map](../PROVENANCE.md) and the digests below to check the bundled evidence.

The checked-in run ledger ([eval/runs/ledger.jsonl](../eval/runs/ledger.jsonl)) records full Solana seal signatures and SHA-256 artifact digests through the Dec 7 fresh-wallet cron completed Dec 8 (`#L7-L10`), alongside the Dec 5 recovery record (`#L5`). The raw pack and summary bundles for Dec 5 recovery and Dec 6–7 cron runs remain outside this checkout and are anchored by those digests.

| Proof | Verified result | Method commit / seal | Evidence |
|---|---|---|---|
| Watchlist · Dec 4 · manual | **6/6 wallets**. 16 investigated, 6 priced, 10 refused. | `40cca4f` · [`3E8twrF2`](https://solscan.io/tx/3E8twrF2tEg71GuPkgKNutp5f4JjWE2sN4xuUfMS8rKoMFCmJx8DfiKKrNDNspNbSDubpwxXPHwaGpN4ab6b3HdB) | [Sealed pack](../eval/sched/2026-12-04/pack.json) · [Run record](../eval/runs/ledger.jsonl#L1) |
| Watchlist · Dec 5 · cron | **14/38 wallets**. 24 failed to produce output after an upstream connection failure. 41 investigated, 19 priced, 22 refused. | `40cca4f` · [`59zc9Ms2`](https://solscan.io/tx/59zc9Ms2qLArRYANmYyneLac6s5BqXgxDMbM5ZAFGKx938V6gQc5gfbHgn3djnkDC9HbJKv7gZMJzDnt2wFTr1cE) | [Sealed partial pack](../eval/sched/2026-12-05/pack.json) · [Run record](../eval/runs/ledger.jsonl#L2) |
| Fresh wallets · Dec 5 · manual, r1 | **8/8 wallets**. 7 investigated, 5 priced, 2 refused. | `2acb318` · `kQ98T5yr` universe · `5dWaAshc` run | [Sealed universe](../eval/fresh/2026-12-05-r1/universe.json) · [Summary](../eval/fresh/2026-12-05-r1/summary.json) · [Seal records](../eval/fresh/seals.json) |
| Fresh wallets · Dec 5 · manual, r2 | **7/7 wallets**. 143 investigated, 124 priced, 19 refused. Median error **1.12% vs 6.25%** on the same 18 held-outs. | `c1c4962` · `2Fmy1DDz` universe · `4NSrhcHd` run | [Sealed universe](../eval/fresh/2026-12-05/universe.json) · [Summary](../eval/fresh/2026-12-05/summary.json) · [Baseline](../eval/fresh/2026-12-05/baseline.md) · [Seal records](../eval/fresh/seals.json) |
| Watchlist recovery · Dec 5 · manual | **24/38 watchlist wallets recovered**. All 24 missing wallets completed, bringing total coverage to 38/38 across the two packs. 57 investigated, 21 priced, 36 refused in recovery. | `40cca4f` · [`3i1gzZEQ`](https://solscan.io/tx/3i1gzZEQB2ZvZZqGXRjbWHB1M1axUBQ9TJV6pmqy6zTc9xWZC5kvj5zY9quBC56madJGrieZbNNBZnGYPYQAJKct) | [Recovery record and parent digest](../eval/runs/ledger.jsonl#L5) |
| Interrupted-run drill · Dec 6 · manual | **3/3 wallets**, one reused and two completed on resume. 12 investigated, 7 priced, 5 refused. 4 HTTP retries, zero duplicate event IDs, 25/25 decisions reproduced including held-outs. | `8a65ac0` · `PaJb3dpM` universe · `3ZPjfixE` run · `2S8jyBjp` recovery | [Sealed universe](../eval/drill_1206/universe.json) · [Step log](../eval/drill_1206/drill.jsonl) · [Run record](../eval/runs/ledger.jsonl#L6) · [Seal records](../eval/drill_1206/seals.json) |
| Watchlist · Dec 6 · cron | **38/38 wallets** first pass (started Dec 7 at 04:35 UTC, completed 04:39 UTC). 107 investigated: 69 priced, 1 range, 37 refused; 1 HTTP retry. | `fea907e` · [`3nB3hTpJ`](https://solscan.io/tx/3nB3hTpJ3Mp8vxHEWdyVRfDWSSuhieMDbQBe46ErK5hhT29in4jay8TmT4QG6inwFjLFkNotYFJfHi1NH7pVF5fL) | Pack SHA-256 `02e88250da664f830417e8c8c40eb75ba2d67672919005136c17410723f14988` · [Run record](../eval/runs/ledger.jsonl#L7) |
| Fresh wallets · Dec 6 · cron | **8/8 wallets** (started Dec 7 at 07:10 UTC, completed 07:26 UTC). 196 investigated: 114 priced, 5 range, 77 refused; 0 retries. Median error **1.80% vs 18.95%** on the same **41** held-outs. | `fea907e` · `R8h6PRZT` universe · [`4HfNyXDh`](https://solscan.io/tx/4HfNyXDhoAxTevC4k1JA9h3joaehxxsyWYDXcSFhCvWxvkhuCyn9ycD69zcdX2pfj7hRq2DvbPTTWJeCwf4FnXj8) | Universe SHA-256 `e37b417739aae5f620abdb0ccf3617d968043602c836005544ecdd3f6f2abbb0` · Summary SHA-256 `2bcb5e586923f743116fa52601020e8e200616b407c2f75aab9411292360e1b6` · [Run record](../eval/runs/ledger.jsonl#L8) |
| Watchlist · Dec 7 · cron | **38/38 wallets** first pass (started Dec 8 at 04:35 UTC, completed 04:38 UTC). 90 investigated: 49 priced, 2 range, 39 refused; 0 retries, 0 errors. | `fea907e` · [`2ABUdbcU`](https://solscan.io/tx/2ABUdbcUZWGq2JEQj9J3V5rH5p9zvuKUS5x9V3Y2s6gcJVaEtDBaK6tHosPQYf38ksrEkkVkZagLJAZcUsy9fYw5) | Pack SHA-256 `1bf87f8989a67f5d12364e0ec6a9c2fb1d28f4274bd0e5c392d2535f0347d09d` · [Run record](../eval/runs/ledger.jsonl#L9) |
| Fresh wallets · Dec 7 · cron | **5/5 wallets** picked by rule r2 (started Dec 8 at 07:10 UTC, completed 07:17 UTC). 65 investigated: 34 priced, 1 range, 30 refused; 0 retries, 0 errors. | `fea907e` · `2hL1MkHV` universe · [`wtcxrzwu`](https://solscan.io/tx/wtcxrzwuHdxNHQRAaGnCmBBYFKhXuTbcbaDRPASpBXvK4Zr5zeCmmof5oEP4JHwG8PZbCXYw589T989xMFM2TMv) | Universe SHA-256 `7acc22fb132eaf97a66148e3bc12f6950992952d42e61e7bf75760b351a4661d` · Summary SHA-256 `71ad7c190eaad3338314c3f8d8daa77db5d4a8ff556aa2ab947eb2b50e8fc028` · [Run record](../eval/runs/ledger.jsonl#L10) |
| Historical · sealed universes | 28 trader and LP wallets (v1), 12 airdrop recipients (v2), fixed before collection. | `4Db4Vfqg` v1 · `4i1iFNGy` v2 | [Universe v1](../eval/predeclared/universe_v1.json) · [Universe v2](../eval/predeclared/universe_v2.json) · [Seal records](../eval/seals.json) |
| Historical · sealed v1 | **106** paired held-outs. Median error **1.51% vs 11.71%**. Errors above 20% **0.94% vs 33.96%**. Tier 1–2 priced **365/382** material rows (95.55%). **23/28** wallets completed in the original seal. | `40ba34c` · `4P1jDgZJ` run | [Sealed output](../eval/batch_1205/v1_sealed.json) · [Seal records](../eval/batch_1205/seals_run.json) · [Recomputed tables](../eval/pack_1205/tables.md#sealedv1) |
| Historical · sealed v2 | **75** paired held-outs. Median error **2.03% vs 21.43%**. | `40ba34c` · `HuAf5BE5` run | [Sealed output](../eval/batch_1205/v2_sealed.json) · [Seal records](../eval/batch_1205/seals_run.json) · [Recomputed tables](../eval/pack_1205/tables.md#sealedv2) |
| Historical · post-hoc reruns | v1 completed **28/28** wallets. Paired median error **1.19% vs 10.61%** (132 rows) for v1 and **2.03% vs 21.43%** (75 rows) for v2. | `40ba34c` · `4wRZC5tn` v1 · `5z8jDExn` v2 | [v1 rerun](../eval/batch_1205/v1_supp.json) · [v2 rerun](../eval/batch_1205/v2_supp.json) · [Seal records](../eval/batch_1205/seals_run.json) |
| Adversarial refusal replay | Zero qualifying trades in the thin-pool case. The same-symbol quote stopped at mint verification. Both cases withheld a price. | Recorded decisions | [Thin pool](../web/cases/ai_idle_pool.json) · [Same-symbol quote](../web/cases/llm_ticker_quote.json) · [Pricing and identity tests](../test/forensics.test.ts) |
| Seal CLI tamper gate | Original bytes print `PASS` (exit 0). An in-memory one-digit edit prints `TAMPER_DETECTED` (exit 1). | Offline file-to-memo check | [Verify in 60 seconds](../README.md#verify-in-60-seconds) · [CLI test](../test/seal.test.ts) · [Solana relay tests](../test/seal-rpc.test.ts) |
| Receipt CLI tamper gate | `node src/receipt.ts verify web/runs/mcp_check_quote_sndk.json` returns `ok` and the digest (exit 0). Editing a receipt field while retaining its digest returns `mismatch hash_mismatch` (exit 1). | Offline canonical-receipt check | [Recorded MCP receipt](../web/runs/mcp_check_quote_sndk.json) · [Receipt tests](../test/receipt.test.ts) |
| MCP smoke and regression gates | Read-only `tools/list` discovers `check_quote` and `defensible_price` with HTTP 200. Hardening verification ran `npm test` with **298 passed, 0 failed, 0 skipped** and found zero OpSec matches in the changed files. | Local, no keys | [Verify in 60 seconds](../README.md#verify-in-60-seconds) · [MCP tests](../test/mcp.test.ts) · [Hard-input tests](../test/hard-inputs.test.ts) · [Web tests](../test/web.test.ts) |

Paired errors compare the agent and the hourly-close baseline on the same scored rows. Recompute the historical comparisons from [the saved rows and counts](../eval/pack_1205/) with `node src/evalpack.ts --check eval/pack_1205`.
