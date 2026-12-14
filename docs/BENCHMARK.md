# How much of the sample could be scored?

PriceRoot estimates a historical market price. This test hides the wallet's trade and
the trades within two seconds on either side from the estimator. The reference price
is the median of nearby trades by other wallets, excluding that transaction. The baseline
uses the close of the hour containing the trade. Both estimates use retrospective data.

| Step | Rows remaining | Reason for the change |
|---|---:|---|
| All held-out observations | 2,959 | Two original batches and eight fresh-wallet runs through Dec 10 |
| Outside the launch window | 1,846 | 1,113 launch rows excluded |
| PriceRoot gave a point estimate | 1,780 | 49 refusals and 17 ranges |
| Also had a market reference | 1,256 | 524 point estimates lacked a comparable reference |
| Both methods scored | 1,184 | 72 had no matching hourly close |

The last row supplies the error rates. That is 40.0% of held-out observations. Wallet
selection favors active pools, so the results may differ for less liquid tokens.

## How much does the final run matter?

| Included data | Matched rows | Median absolute percentage error, PriceRoot | Hourly close |
|---|---:|---:|---:|
| Through Dec 8 | 506 | 1.68% | 14.40% |
| Through Dec 9 | 741 | 1.84% | 15.64% |
| Dec 10 only | 443 | 0.29% | 5.98% |
| Through Dec 10 | 1,184 | 1.14% | 11.94% |

The final run contributes 37.4% of the matched observations. It has lower error for
both methods. Across all ten runs, 20 estimates from PriceRoot and 441 hourly closes
missed the reference by over 20%. The intervals in the README use 2,000 bootstrap
resamples clustered by token, so rows sharing a mint stay together.

## What happened on Dec 10?

The 48-wallet list and [agent summary](../eval/fresh/2026-12-10/summary.json) have
separate Solana memo hashes. Two timeouts led to a manual resume with indexed
transaction lookups and cached sort keys. The recorded commit identifies the base
revision. One wallet hit the request cap and the summary marks the run incomplete.
All 48 remain in the record. The completed rows include 450 non-launch estimates with
a market reference and 443 with a comparable close.

The original hourly comparison exceeded the runtime's string limit while writing
the report. Its [original ledger](../eval/fresh/2026-12-10/ledger.json) shows zero
paired rows. I replayed the 940 saved hourly responses (845 distinct requests)
offline with the same scoring code and a row-by-row writer. No prices were fetched again.
The [recovery record](../eval/fresh/2026-12-10/recovery.json) identifies the derived
[paired rows](../eval/fresh/2026-12-10/paired.csv) by SHA-256. The on-chain summary
covers the agent results only. The hourly comparison was computed separately.

## Check the numbers without an API key

Run these commands at the repository root with Node 22.18 or later.

```sh
node src/pooled.ts --check
node --test test/pooled.test.ts test/baseline-batch.test.ts test/fresh-site.test.ts
```

The check rebuilds the pooled report from per-row files. Tests recompute paired
errors, coverage, sensitivity, the recovery checksum and summary digests against
the local seal records. To check a memo independently, open the Solana transaction
identified by the run signature in [the seal list](../eval/fresh/seals.json)
and compare its digest with the SHA-256 of the corresponding summary file.

The published records support recomputing statistics from the derived observations.
Replaying the original HTTP calls requires the private raw snapshots.

## Follow-up validation runs (Dec 11–13)

Three separate post-pooled fresh-wallet runs (`fresh-r4`, 48 wallets/day, each wallet list sealed before collection) are published under `eval/validation/` and kept separate from the Dec 10 pooled benchmark (collection windows can overlap):

| Day | Wallets | Held-out events | Paired rows | PriceRoot median | Hourly close | Files |
|---|---:|---:|---:|---:|---:|---|
| 2026-12-11 | 48/48 (1 retry) | 982 | 517 | **0.31%** | 3.92% | [universe](../eval/validation/2026-12-11/universe.json) · [summary](../eval/validation/2026-12-11/summary.json) · [ledger](../eval/validation/2026-12-11/ledger.json) · [paired.csv](../eval/validation/2026-12-11/paired.csv) |
| 2026-12-12 | 47/48 (1 partial) | 920 | 382 | **0.23%** | 7.78% | [universe](../eval/validation/2026-12-12/universe.json) · [summary](../eval/validation/2026-12-12/summary.json) · [ledger](../eval/validation/2026-12-12/ledger.json) · [paired.csv](../eval/validation/2026-12-12/paired.csv) |
| 2026-12-13 | 48/48 | 691 | 408 | **0.29%** | 4.97% | [universe](../eval/validation/2026-12-13/universe.json) · [summary](../eval/validation/2026-12-13/summary.json) · [ledger](../eval/validation/2026-12-13/ledger.json) · [paired.csv](../eval/validation/2026-12-13/paired.csv) |

The seals cover each day's selection (`universe.json`) and summary (`summary.json`). Each `paired.csv` is derived separately with [`extractFresh`](../src/pooled.ts). Verify all three days offline from the repository root with Python 3:

```sh
python3 - <<'PY'
import csv, hashlib, json, statistics
from pathlib import Path
for day in ('2026-12-11', '2026-12-12', '2026-12-13'):
    base = Path('eval/validation') / day
    ledger = json.loads((base / 'ledger.json').read_text())
    for name in ('universe', 'summary'):
        assert hashlib.sha256((base / (name + '.json')).read_bytes()).hexdigest() == ledger[name + '_sha256']
    with (base / 'paired.csv').open() as f:
        rows = list(csv.DictReader(f))
    assert len(rows) == ledger['paired_n']
    agent = statistics.median(float(row['agent_market_error_pct']) for row in rows)
    naive = statistics.median(float(row['naive_market_error_pct']) for row in rows)
    print(day, f'n={len(rows)}', f'agent={agent:.2f}%', f'naive={naive:.2f}%')
PY
```
