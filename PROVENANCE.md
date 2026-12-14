# Source provenance · Dec 14, 2026

This snapshot comes from private revision `abd05a67a8a0687d423fdaa037685a4e1f2162f3`, extended on Dec 14 with the valuation ledger, CI workflow, and the sealed daily packs and fresh-wallet validation runs through Dec 13. Run `sha256sum -c SHA256SUMS` from the repository root to verify the exported files. The manifest excludes itself.

PriceRoot was called Unpriced until Dec 12, so every seal from its keypair (`EK6yHj9snddYte8WLrd1tcNgvvEfmAopcPtQMowzhRoT`) uses the memo prefix `unpriced:v1`. The first seal, the wallet list for the first benchmark, landed on Dec 4 at 15:12 UTC (`4Db4VfqgZZX38tZBvDiXhybR9rSEM7v9cfqvE43CvmowaheyX3K5uptktaiVBGdwGBqkAj9oGN8Emh6QdGS3KF8j`). These seals are dated proof of the work before this repository's Dec 12 export.

The Dec 4, 2026 repository began with event extraction, evidence tiers, web output and tests developed Dec 2. The Dec 5 evaluation pack, Dec 6 recovery drill, watchlist packs through Dec 13, fresh runs through Dec 10 and validation runs for Dec 11–13 retain their original sealed bytes. Dec 12 changes include the valuation example and receipt verification UI. Dec 13–14 changes add checks on the historical evidence window, trade references, unit timing, the persistent valuation ledger, and publishing all 43 on-chain memo artifacts. Historical method IDs identify private revisions. Use the table to locate the corresponding evidence in this export.

| Day | Job | Method | Sealed artifact in this repository |
|---|---|---|---|
| 2026-12-04 | watchlist | 40cca4f | [eval/sched/2026-12-04/pack.json](eval/sched/2026-12-04/pack.json) |
| 2026-12-05 | watchlist | 40cca4f | [eval/sched/2026-12-05/pack.json](eval/sched/2026-12-05/pack.json) |
| 2026-12-05 | fresh (r1) | 2acb318 | [eval/fresh/2026-12-05-r1/summary.json](eval/fresh/2026-12-05-r1/summary.json) |
| 2026-12-05 | fresh (r2) | c1c4962 | [eval/fresh/2026-12-05/summary.json](eval/fresh/2026-12-05/summary.json) |
| 2026-12-05 | watchlist_recovery | 40cca4f | [eval/sched/2026-12-05/pack_recovery.json](eval/sched/2026-12-05/pack_recovery.json) |
| 2026-12-06 | drill | 8a65ac0 | [eval/drill_1206/summary.json](eval/drill_1206/summary.json) |
| 2026-12-06 | watchlist | fea907e | [eval/sched/2026-12-06/pack.json](eval/sched/2026-12-06/pack.json) |
| 2026-12-06 | fresh | fea907e | [eval/fresh/2026-12-06/summary.json](eval/fresh/2026-12-06/summary.json) |
| 2026-12-07 | watchlist | fea907e | [eval/sched/2026-12-07/pack.json](eval/sched/2026-12-07/pack.json) |
| 2026-12-07 | fresh | fea907e | [eval/fresh/2026-12-07/summary.json](eval/fresh/2026-12-07/summary.json) |
| 2026-12-08 | watchlist | fea907e | [eval/sched/2026-12-08/pack.json](eval/sched/2026-12-08/pack.json) |
| 2026-12-08 | fresh (r2 / r3) | fea907e | [eval/fresh/2026-12-08/summary.json](eval/fresh/2026-12-08/summary.json) · [2026-12-08-r3/summary.json](eval/fresh/2026-12-08-r3/summary.json) |
| 2026-12-09 | watchlist | fea907e | [eval/sched/2026-12-09/pack.json](eval/sched/2026-12-09/pack.json) |
| 2026-12-09 | fresh (r3) | fea907e | [eval/fresh/2026-12-09/summary.json](eval/fresh/2026-12-09/summary.json) |
| 2026-12-10 | watchlist | fea907e | [eval/sched/2026-12-10/pack.json](eval/sched/2026-12-10/pack.json) |
| 2026-12-10 | fresh (r4) | fea907e | [eval/fresh/2026-12-10/summary.json](eval/fresh/2026-12-10/summary.json) |
| 2026-12-11 | watchlist | fea907e | [eval/sched/2026-12-11/pack.json](eval/sched/2026-12-11/pack.json) |
| 2026-12-11 | validation (r4) | fea907e | [eval/validation/2026-12-11/summary.json](eval/validation/2026-12-11/summary.json) |
| 2026-12-12 | watchlist | fea907e | [eval/sched/2026-12-12/pack.json](eval/sched/2026-12-12/pack.json) |
| 2026-12-12 | validation (r4) | fea907e | [eval/validation/2026-12-12/summary.json](eval/validation/2026-12-12/summary.json) |
| 2026-12-13 | watchlist | fea907e | [eval/sched/2026-12-13/pack.json](eval/sched/2026-12-13/pack.json) |
| 2026-12-13 | validation (r4) | fea907e | [eval/validation/2026-12-13/summary.json](eval/validation/2026-12-13/summary.json) |
