# Recomputed evaluation tables

All errors are absolute percentages. Paired arms use identical non-launch rows. Unpaired headline denominators remain separate.
Bootstrap: seed 1205, 2,000 cluster resamples; percentile 95% intervals of each arm’s median. A sampled cluster retains every row, including multiplicity.

## sealed/v1

| Flow | Count |
|---|---:|
| wallets | 28 |
| wallets_complete | 23 |
| wallets_with_unknown_discovery | 5 |
| exceptions_discovered | 6837 |
| investigated | 642 |
| material_count | 382 |
| material_priced_tier_1_2 | 365 |
| material_indicative_usd | 976324.5975033054 |
| heldout | 390 |
| launch_second_excluded | 91 |
| non_launch | 299 |
| non_launch_priced | 270 |
| non_launch_refused | 21 |
| non_launch_range | 8 |
| with_market_truth | 136 |
| priced_with_market_truth | 135 |
| refused_with_market_truth | 1 |
| range_with_market_truth | 0 |
| by_tier.exact_trade | 84 |
| by_tier.nearest_trades | 341 |
| by_tier.candle_range | 13 |
| by_tier.could_not_determine | 204 |
| refusals_by_cause.launch_window | 8 |
| refusals_by_cause.not_indexed | 128 |
| refusals_by_cause.pre_coverage | 3 |
| refusals_by_cause.thin_evidence | 65 |
| method.cap_per_wallet | 40 |
| method.material_threshold_usd | 1 |
| method.tail_threshold_pct | 20 |
| method.blind_seconds | 2 |
| method.max_window_minutes | 30 |
| method.from_date | 20260515 |
| method.to_date | 20261205 |
| method.threshold.heldout_market_p50_max_pct_non_launch | 10 |
| method.threshold.heldout_n_min | 100 |
| method.threshold.material_exceptions_min | 20 |
| method.threshold.priced_tier_1_2_share_min | 0.5 |
| method.triage.0.rows | 16 |
| method.triage.0.right | 8 |
| method.triage.0.wrong | 8 |
| method.triage.0.refused | 0 |
| method.triage.1.rows | 16 |
| method.triage.1.right | 0 |
| method.triage.1.wrong | 2 |
| method.triage.1.refused | 14 |
| method.triage.1.model_cost_usd | 0.03126 |
| method.triage.2.rows | 16 |
| method.triage.2.right | 11 |
| method.triage.2.wrong | 0 |
| method.triage.2.refused | 5 |
| method.triage.2.coingecko_urls_per_row | 10.6 |
| method.triage.3.rows | 16 |
| method.triage.3.right | 11 |
| method.triage.3.wrong | 0 |
| method.triage.3.refused | 5 |
| method.triage.3.coingecko_urls_per_row | 11.1 |
| method.triage.3.model_cost_usd | 0.06823 |

| Comparison | Truth | Arm | n | Median % | p90 % | p95 % | Max % | >20% share | Mint median 95% | Wallet median 95% |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| unpaired | market | agent | 135 | 1.4841 | 7.7521 | 10.9726 | 22.7638 | 0.0074 | 1.1015–2.2366 | 0.9849–2.0840 |
| unpaired | market | naive | 106 | 11.7139 | 56.4811 | 95.6074 | 299.3187 | 0.3396 | 4.6041–20.7802 | 2.9121–22.5816 |
| unpaired | onchain | agent | 192 | 2.8233 | 12.1375 | 20.2851 | 115.8186 | 0.0573 | 2.2190–4.4952 | 2.1275–5.7413 |
| unpaired | onchain | naive | 152 | 11.6201 | 82.8070 | 220.6530 | 1299.5459 | 0.4079 | 8.1211–24.8904 | 7.7661–29.2426 |
| paired | market | agent | 106 | 1.5137 | 6.8447 | 10.9266 | 22.7638 | 0.0094 | 1.0053–2.2632 | 0.9849–1.9359 |
| paired | market | naive | 106 | 11.7139 | 56.4811 | 95.6074 | 299.3187 | 0.3396 | 4.6041–20.7802 | 2.9121–22.5816 |
| paired | onchain | agent | 145 | 3.0983 | 14.6081 | 21.7943 | 115.8186 | 0.0759 | 2.1982–5.5515 | 2.1437–6.2069 |
| paired | onchain | naive | 145 | 11.2453 | 68.3725 | 98.0421 | 445.0107 | 0.3793 | 7.9327–24.6359 | 6.3590–28.8883 |

### per_cause

| Group | Held-out | Priced | Refused | Range | Market paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% | Onchain paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| launch_window | 91 | 0 | 91 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| normal | 224 | 216 | 0 | 8 | 73 | 1.6367 / 8.1713 / 12.6723 / 22.7638 / 0.0137 | 17.8792 / 68.2554 / 146.5781 / 299.3187 / 0.4795 | 109 | 3.6017 / 18.1907 / 24.7749 / 115.8186 / 0.1009 | 16.4365 / 85.7452 / 189.9670 / 445.0107 / 0.4771 |
| pool_not_in_index | 54 | 54 | 0 | 0 | 33 | 0.9980 / 3.0018 / 4.4910 / 9.8960 / 0.0000 | 4.6041 / 15.0369 / 18.5869 / 28.0449 / 0.0303 | 36 | 2.1642 / 6.2139 / 6.8734 / 13.7320 / 0.0000 | 5.8990 / 16.5487 / 21.7178 / 29.6244 / 0.0833 |
| suspect_pool | 2 | 0 | 2 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| thin_evidence | 19 | 0 | 19 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |

### per_wallet

| Group | Held-out | Priced | Refused | Range | Market paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% | Onchain paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| FtWj7MLjfwSSShy84MvLuqY79864fEVJ5hrXNKEWsYbL | 30 | 25 | 5 | 0 | 19 | 2.5482 / 11.6646 / 14.4123 / 18.1741 / 0.0000 | 19.7914 / 252.9290 / 266.4922 / 299.3187 / 0.4737 | 23 | 6.2139 / 16.5740 / 17.5889 / 21.8977 / 0.0435 | 35.7635 / 226.4954 / 258.2921 / 308.5840 / 0.6087 |
| yEyQQsFFCLm37LsYv6EwSrByLqshGBRd6BwrAMfytAF | 1 | 1 | 0 | 0 | 1 | 0.6426 / 0.6426 / 0.6426 / 0.6426 / 0.0000 | 18.4970 / 18.4970 / 18.4970 / 18.4970 / 0.0000 | 1 | 1.2463 / 1.2463 / 1.2463 / 1.2463 / 0.0000 | 20.0267 / 20.0267 / 20.0267 / 20.0267 / 1.0000 |
| Bwdh18LjinKvmaaygPVukBpjisPy1VkrnzKUAYuzHuNc | 30 | 0 | 30 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| ZWcsv3EoMwyGQQAsfVxRYGTEtMsQD26FD7qcXGZEybX | 30 | 30 | 0 | 0 | 7 | 0.0951 / 3.0260 / 5.1047 / 7.1835 / 0.0000 | 9.0693 / 23.9689 / 30.6679 / 37.3669 / 0.1429 | 21 | 2.0853 / 4.3883 / 4.4562 / 5.0893 / 0.0000 | 6.7798 / 10.3729 / 11.2453 / 21.5594 / 0.0476 |
| 8e9bkF9q2cZqRpLqGNgimr19mhHarW7p1yvSreTC6qg6 | 29 | 26 | 2 | 1 | 9 | 2.5132 / 7.0613 / 8.7604 / 10.4596 / 0.0000 | 20.7463 / 40.8980 / 55.1950 / 69.4920 / 0.5556 | 10 | 2.9477 / 10.0348 / 11.0136 / 11.9924 / 0.0000 | 26.8886 / 37.1087 / 53.4581 / 69.8075 / 0.6000 |
| GknXGg8RsBa2Ka4osTGVzpTzNn5PjR7AYnFKDn66NtmC | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| Ds57hh7gpkrN5gHWvGEgUBHNorxbjwp94raJ3rbRrJk3 | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 9z332Pxs4xaz7CdE4sYPEHu9a9qrxcUTkbvMXVo1q1Q8 | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 9QcSr3CnaXh6WCoFgv77WRZh99hKUjvMPEneJpaVpJD8 | 7 | 7 | 0 | 0 | 1 | 0.2164 / 0.2164 / 0.2164 / 0.2164 / 0.0000 | 2.9121 / 2.9121 / 2.9121 / 2.9121 / 0.0000 | 7 | 1.0989 / 2.8886 / 3.2345 / 3.5803 / 0.0000 | 8.6716 / 10.8525 / 11.0509 / 11.2492 / 0.0000 |
| 2p31Fmo5A5koaMVNWppXYZqA8S6wDCUzDcrmHF6ahH2p | 3 | 3 | 0 | 0 | 2 | 0.1163 / 0.1163 / 0.1163 / 0.1163 / 0.0000 | 2.6144 / 2.6144 / 2.6144 / 2.6144 / 0.0000 | 1 | 1.7372 / 1.7372 / 1.7372 / 1.7372 / 0.0000 | 9.2312 / 9.2312 / 9.2312 / 9.2312 / 0.0000 |
| 8bXzTJq3sNkzD8T1mXVCaMvg1D3CL1heYJBgSPM8WVow | 13 | 13 | 0 | 0 | 9 | 0.8331 / 3.0018 / 3.0018 / 3.0018 / 0.0000 | 4.6041 / 5.7550 / 5.7550 / 5.7550 / 0.0000 | 13 | 1.6381 / 3.6981 / 4.0867 / 4.0867 / 0.0000 | 5.7657 / 7.7034 / 8.1211 / 8.1211 / 0.0000 |
| ZXezTa6K1KEtbZwodqu6ScPWraVVdu1Y1AjotR5se5p | 30 | 0 | 30 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 6ZhJwthNyk4Qu7Cf3ymp9TSBcp8h1ZNMdfeD7LzsQmAB | 22 | 5 | 17 | 0 | 2 | 6.9765 / 12.4034 / 13.0818 / 13.7601 / 0.0000 | 46.3731 / 51.0414 / 51.6249 / 52.2085 / 1.0000 | 3 | 20.1760 / 23.4478 / 23.8568 / 24.2657 / 0.6667 | 38.8324 / 47.3625 / 48.4287 / 49.4950 / 1.0000 |
| 27xB5gydCM7LPcDuJA6oNShGTVSAeNjmi5r95uB5z2cK | 25 | 25 | 0 | 0 | 9 | 1.6235 / 3.1256 / 3.1256 / 3.1256 / 0.0000 | 2.1135 / 2.8899 / 2.8899 / 2.8899 / 0.0000 | 0 | — / — / — / — / — | — / — / — / — / — |
| 9kGPGogkW5TbjVtRNBY6XbBNRguH93sjnvmURZR6qGiL | 30 | 29 | 0 | 1 | 13 | 1.3367 / 4.7843 / 6.5040 / 8.1312 / 0.0000 | 2.9114 / 17.5606 / 24.9709 / 35.6086 / 0.0769 | 8 | 2.1843 / 2.8043 / 3.0510 / 3.2977 / 0.0000 | 2.5411 / 10.1003 / 12.8005 / 15.5007 / 0.0000 |
| EPzqisGz8Q9s1tLrgTXp8QZfdQSGwxLLFS998mr8d4v5 | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| HNwmr8L4saZfiXbqkvCccVYqCsadhFVVHs8jCn4sYTud | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 6bCFu4zFAnWUvQ12vdMRwtEH8bQVwbvEUx3AbdX7NA7V | 30 | 23 | 7 | 0 | 13 | 1.1230 / 5.4356 / 5.8447 / 6.2572 / 0.0000 | 45.7847 / 87.1094 / 94.6954 / 96.2588 / 0.8462 | 16 | 2.0381 / 17.9229 / 29.1930 / 41.4288 / 0.1250 | 52.6739 / 88.7081 / 94.3192 / 96.3380 / 0.8750 |
| CiDemZqZiVY4fx8Vhq8PB4YUyq6QSet7zqB1x3UNiPZA | 30 | 30 | 0 | 0 | 7 | 1.5433 / 7.0290 / 7.6052 / 8.1813 / 0.0000 | 15.6401 / 25.6615 / 32.6618 / 39.6620 / 0.1429 | 16 | 2.9247 / 10.7173 / 14.0850 / 20.4184 / 0.0625 | 15.3283 / 31.1100 / 35.3141 / 40.5027 / 0.2500 |
| FJwnuAqjMY1wUPXzc68bQ9ASqQb53QHB8MCa4iTqdDoL | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| AopLsufv1Y3DCjPJvf8D3txKTU8obfveR5ST6mSEyh4u | 30 | 26 | 4 | 0 | 12 | 2.1378 / 5.8283 / 13.4612 / 22.7638 / 0.0833 | 14.9309 / 35.2486 / 47.9088 / 63.3093 / 0.5000 | 13 | 8.6725 / 12.4735 / 17.9060 / 25.9289 / 0.0769 | 28.9932 / 67.9690 / 74.1270 / 74.1406 / 0.5385 |
| 5d59ZyLJqssR9t5aR5CUUNd8QFLP3QjZGLePoSBLGdtx | 30 | 14 | 16 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 5X6aRgy8uuff8xZk77F1XYtyiJJChpkSbkWoCZBFTgN4 | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| HANSS3wDJauvTw9Jd7izu63hhWtMCozrydzBkKAHv7Yx | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| FrQu49kEhbzvgAg6FmQCN2xrSDeh28bYimrDvGjP23iH | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 2gJeokN2e2FkA7wSrPXgzBLmMUCk6hXQgiMPEmjEafZ4 | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| FjZqcxKwcZB59yUhB3zx3TzS6gQURQBALBWNPQgafEeh | 1 | 0 | 1 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| DRuMN2dTEwaRuKHJFgY2qKmYGd6wzevV9qo4NK14jF1w | 19 | 13 | 0 | 6 | 2 | 6.7862 / 10.9149 / 11.4310 / 11.9470 / 0.0000 | 6.2868 / 7.3930 / 7.5313 / 7.6695 / 0.0000 | 13 | 9.2531 / 84.2866 / 104.5277 / 115.8186 / 0.3077 | 13.4814 / 219.4078 / 319.2793 / 445.0107 / 0.3846 |
## sealed/v2

| Flow | Count |
|---|---:|
| wallets | 12 |
| wallets_complete | 10 |
| wallets_with_unknown_discovery | 1 |
| exceptions_discovered | 130498 |
| investigated | 275 |
| material_count | 253 |
| material_priced_tier_1_2 | 213 |
| material_indicative_usd | 193267.75666653126 |
| heldout | 206 |
| launch_second_excluded | 20 |
| non_launch | 186 |
| non_launch_priced | 184 |
| non_launch_refused | 0 |
| non_launch_range | 2 |
| with_market_truth | 104 |
| priced_with_market_truth | 104 |
| refused_with_market_truth | 0 |
| range_with_market_truth | 0 |
| by_tier.exact_trade | 58 |
| by_tier.nearest_trades | 166 |
| by_tier.candle_range | 18 |
| by_tier.could_not_determine | 33 |
| refusals_by_cause.launch_window | 17 |
| refusals_by_cause.not_indexed | 7 |
| refusals_by_cause.pre_coverage | 2 |
| refusals_by_cause.thin_evidence | 7 |
| method.cap_per_wallet | 40 |
| method.material_threshold_usd | 1 |
| method.tail_threshold_pct | 20 |
| method.blind_seconds | 2 |
| method.max_window_minutes | 30 |
| method.from_date | 20260515 |
| method.to_date | 20261205 |
| method.threshold.heldout_market_p50_max_pct_non_launch | 10 |
| method.threshold.heldout_n_min | 100 |
| method.threshold.material_exceptions_min | 20 |
| method.threshold.priced_tier_1_2_share_min | 0.5 |

| Comparison | Truth | Arm | n | Median % | p90 % | p95 % | Max % | >20% share | Mint median 95% | Wallet median 95% |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| unpaired | market | agent | 104 | 2.1420 | 6.0433 | 8.0177 | 20.9225 | 0.0096 | 1.3043–3.6270 | 1.6977–2.6198 |
| unpaired | market | naive | 75 | 21.4282 | 53.3208 | 68.3758 | 111.0759 | 0.5333 | 7.4740–30.3528 | 8.8396–30.4657 |
| unpaired | onchain | agent | 165 | 3.7996 | 9.1926 | 19.3322 | 39.7903 | 0.0485 | 2.8645–4.7757 | 2.7573–4.7702 |
| unpaired | onchain | naive | 125 | 11.8435 | 50.6004 | 60.7329 | 107.6855 | 0.4160 | 4.3071–28.7313 | 4.1597–27.1912 |
| paired | market | agent | 75 | 2.0253 | 5.1528 | 7.0406 | 20.9225 | 0.0133 | 1.0353–3.7793 | 1.0353–3.3410 |
| paired | market | naive | 75 | 21.4282 | 53.3208 | 68.3758 | 111.0759 | 0.5333 | 7.4740–30.3528 | 8.8396–30.4657 |
| paired | onchain | agent | 123 | 3.7996 | 9.7773 | 20.4324 | 39.7903 | 0.0650 | 2.6342–4.9550 | 2.6143–4.8679 |
| paired | onchain | naive | 123 | 11.8435 | 51.2739 | 60.9164 | 107.6855 | 0.4146 | 4.3104–29.0026 | 4.1639–25.8486 |

### per_cause

| Group | Held-out | Priced | Refused | Range | Market paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% | Onchain paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| launch_window | 20 | 0 | 20 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| normal | 149 | 147 | 0 | 2 | 50 | 1.8742 / 5.4631 / 8.9148 / 20.9225 / 0.0200 | 30.3528 / 62.2514 / 81.6525 / 111.0759 / 0.6600 | 99 | 3.7527 / 12.9093 / 20.6967 / 39.7903 / 0.0808 | 14.0639 / 53.5917 / 65.4535 / 107.6855 / 0.4646 |
| pool_not_in_index | 35 | 35 | 0 | 0 | 23 | 3.3410 / 4.8906 / 5.2814 / 6.8798 / 0.0000 | 7.4740 / 27.7422 / 27.7422 / 49.4835 / 0.3043 | 22 | 4.5578 / 7.2661 / 8.5253 / 8.5857 / 0.0000 | 8.3207 / 29.3148 / 30.6999 / 48.4993 / 0.2273 |
| suspect_pool | 2 | 2 | 0 | 0 | 2 | 0.8882 / 0.8882 / 0.8882 / 0.8882 / 0.0000 | 4.5462 / 4.5462 / 4.5462 / 4.5462 / 0.0000 | 2 | 1.5696 / 1.5696 / 1.5696 / 1.5696 / 0.0000 | 3.8275 / 3.8275 / 3.8275 / 3.8275 / 0.0000 |

### per_wallet

| Group | Held-out | Priced | Refused | Range | Market paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% | Onchain paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 98iLzmGrhYoMGD5c2erHoJBkRWfL7iN5Hf3NE8cNJNGe | 30 | 30 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 2 | 4.1800 / 4.5132 / 4.5548 / 4.5965 / 0.0000 | 2.4943 / 2.8507 / 2.8953 / 2.9398 / 0.0000 |
| 9eZmNfqjrUH7JBJLnSKBrqk9PYgDsrLBzCRzYz6mxL6J | 30 | 21 | 9 | 0 | 7 | 4.7829 / 5.0513 / 5.1719 / 5.2924 / 0.0000 | 5.0486 / 52.5563 / 76.7051 / 100.8538 / 0.2857 | 19 | 5.2120 / 8.5857 / 8.5909 / 8.6380 / 0.0000 | 4.5043 / 26.3453 / 54.4904 / 107.6855 / 0.1579 |
| 8effSDFjAZEG1issx37JRCEYM5TgiBPAxgyaUBcu4ftt | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 5x4pPF8hCwQmz4cKEQftxgvqqjMXhyqyVvE33rH8EY16 | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 1nc1nerator11111111111111111111111111111111 | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| CwUHN4zTn5wiEYoZjsP4FrDvAT9heDWewCTQjhgwhJqS | 30 | 25 | 4 | 1 | 2 | 3.8158 / 6.4732 / 6.8054 / 7.1376 / 0.0000 | 21.1045 / 30.3855 / 31.5456 / 32.7057 / 0.5000 | 25 | 2.5322 / 7.1009 / 8.3904 / 10.2510 / 0.0000 | 1.9370 / 34.5318 / 35.5059 / 40.0963 / 0.2000 |
| EJa8hKLxkSBvxT5ipKPyTfAvQCoSVUP87YoicTeuZ5xp | 26 | 24 | 2 | 0 | 19 | 2.0253 / 3.5821 / 4.5139 / 4.5139 / 0.0000 | 8.8396 / 27.7422 / 34.2195 / 92.5153 / 0.3684 | 8 | 3.3859 / 5.9134 / 7.9619 / 10.0103 / 0.0000 | 29.3148 / 53.4011 / 79.8007 / 106.2003 / 0.6250 |
| HTtAfcqjdxtZSznHPNfREcphmvKaKUsqT1WjsT95dKum | 30 | 27 | 2 | 1 | 14 | 1.0139 / 4.3589 / 5.8691 / 6.8798 / 0.0000 | 22.6330 / 48.7192 / 50.2237 / 51.5983 / 0.5714 | 23 | 3.0033 / 6.1085 / 7.2500 / 7.4279 / 0.0000 | 16.4231 / 47.8371 / 51.6026 / 59.2656 / 0.4348 |
| 54QZw1qALypA9xq72TsKv3fSKs6dZmZozBtXc5eopVdu | 30 | 27 | 3 | 0 | 18 | 1.4508 / 4.0675 / 4.1170 / 4.3973 / 0.0000 | 30.6129 / 43.2614 / 43.2728 / 43.3372 / 0.5556 | 20 | 3.0840 / 4.7916 / 5.7676 / 7.4087 / 0.0000 | 24.8156 / 42.0681 / 42.3276 / 42.3276 / 0.5500 |
| GgbCFRHHAPv5i1fqt1D1buf8FPNA31oKrkZvXDyZymsT | 30 | 30 | 0 | 0 | 15 | 3.7793 / 12.3323 / 15.8256 / 20.9225 / 0.0667 | 35.6862 / 68.3758 / 81.1858 / 111.0759 / 0.8000 | 26 | 7.5964 / 23.4671 / 25.4859 / 39.7903 / 0.3077 | 29.2993 / 67.2373 / 69.5718 / 105.1386 / 0.6538 |
| 3tQsMZJogTLCyJ2YLi9YLCSJ6aVNeFKyBVdh8JJhmZ9U | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
## post_hoc/v1

| Flow | Count |
|---|---:|
| wallets | 28 |
| wallets_complete | 28 |
| wallets_with_unknown_discovery | 0 |
| exceptions_discovered | 19550 |
| investigated | 826 |
| material_count | 494 |
| material_priced_tier_1_2 | 466 |
| material_indicative_usd | 1047089.5750100204 |
| heldout | 487 |
| launch_second_excluded | 114 |
| non_launch | 373 |
| non_launch_priced | 342 |
| non_launch_refused | 22 |
| non_launch_range | 9 |
| with_market_truth | 170 |
| priced_with_market_truth | 169 |
| refused_with_market_truth | 1 |
| range_with_market_truth | 0 |
| by_tier.exact_trade | 84 |
| by_tier.nearest_trades | 468 |
| by_tier.candle_range | 13 |
| by_tier.could_not_determine | 261 |
| refusals_by_cause.launch_window | 20 |
| refusals_by_cause.not_indexed | 172 |
| refusals_by_cause.pre_coverage | 4 |
| refusals_by_cause.thin_evidence | 65 |
| method.cap_per_wallet | 40 |
| method.material_threshold_usd | 1 |
| method.tail_threshold_pct | 20 |
| method.blind_seconds | 2 |
| method.max_window_minutes | 30 |
| method.from_date | 20260515 |
| method.to_date | 20261205 |
| method.threshold.heldout_market_p50_max_pct_non_launch | 10 |
| method.threshold.heldout_n_min | 100 |
| method.threshold.material_exceptions_min | 20 |
| method.threshold.priced_tier_1_2_share_min | 0.5 |

| Comparison | Truth | Arm | n | Median % | p90 % | p95 % | Max % | >20% share | Mint median 95% | Wallet median 95% |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| unpaired | market | agent | 169 | 1.1731 | 6.6101 | 10.2342 | 22.7638 | 0.0059 | 0.8782–1.7945 | 0.6426–1.7601 |
| unpaired | market | naive | 132 | 10.6096 | 63.0718 | 108.6035 | 299.3187 | 0.3485 | 5.1338–22.6758 | 4.6041–19.7914 |
| unpaired | onchain | agent | 258 | 2.5929 | 13.5885 | 21.4582 | 115.8186 | 0.0659 | 2.0195–4.3301 | 1.4257–5.1693 |
| unpaired | onchain | naive | 199 | 11.2492 | 92.4041 | 160.9991 | 1299.5459 | 0.4020 | 8.1211–22.1930 | 7.6499–25.0629 |
| paired | market | agent | 132 | 1.1900 | 6.2604 | 10.1496 | 22.7638 | 0.0076 | 0.8331–1.7354 | 0.5933–1.7354 |
| paired | market | naive | 132 | 10.6096 | 63.0718 | 108.6035 | 299.3187 | 0.3485 | 5.1338–22.6758 | 4.6041–19.7914 |
| paired | onchain | agent | 191 | 2.9508 | 16.6393 | 24.6900 | 115.8186 | 0.0838 | 2.1437–5.0268 | 1.7404–5.7501 |
| paired | onchain | naive | 191 | 10.3729 | 74.1406 | 106.4480 | 445.0107 | 0.3770 | 7.7930–20.0267 | 7.0376–22.3370 |

### per_cause

| Group | Held-out | Priced | Refused | Range | Market paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% | Onchain paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| launch_window | 114 | 0 | 114 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| normal | 273 | 265 | 0 | 8 | 93 | 1.3527 / 7.9416 / 11.4282 / 22.7638 / 0.0108 | 16.3278 / 93.2127 / 221.8951 / 299.3187 / 0.4731 | 146 | 3.5910 / 19.9608 / 25.7252 / 115.8186 / 0.1027 | 15.9686 / 92.5136 / 150.1475 / 445.0107 / 0.4658 |
| pool_not_in_index | 78 | 77 | 0 | 1 | 39 | 0.9343 / 3.0018 / 3.4836 / 9.8960 / 0.0000 | 4.6041 / 15.5863 / 20.6167 / 95.0541 / 0.0513 | 45 | 1.7146 / 6.2139 / 8.3242 / 99.6493 / 0.0222 | 6.0324 / 17.2386 / 22.0663 / 99.3283 / 0.0889 |
| pre_coverage | 1 | 0 | 1 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| suspect_pool | 2 | 0 | 2 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| thin_evidence | 19 | 0 | 19 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |

### per_wallet

| Group | Held-out | Priced | Refused | Range | Market paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% | Onchain paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| FtWj7MLjfwSSShy84MvLuqY79864fEVJ5hrXNKEWsYbL | 30 | 25 | 5 | 0 | 19 | 2.5482 / 11.6646 / 14.4123 / 18.1741 / 0.0000 | 19.7914 / 252.9290 / 266.4922 / 299.3187 / 0.4737 | 23 | 6.2139 / 16.5740 / 17.5889 / 21.8977 / 0.0435 | 35.7635 / 226.4954 / 258.2921 / 308.5840 / 0.6087 |
| yEyQQsFFCLm37LsYv6EwSrByLqshGBRd6BwrAMfytAF | 1 | 1 | 0 | 0 | 1 | 0.6426 / 0.6426 / 0.6426 / 0.6426 / 0.0000 | 18.4970 / 18.4970 / 18.4970 / 18.4970 / 0.0000 | 1 | 1.2463 / 1.2463 / 1.2463 / 1.2463 / 0.0000 | 20.0267 / 20.0267 / 20.0267 / 20.0267 / 1.0000 |
| Bwdh18LjinKvmaaygPVukBpjisPy1VkrnzKUAYuzHuNc | 30 | 0 | 30 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| ZWcsv3EoMwyGQQAsfVxRYGTEtMsQD26FD7qcXGZEybX | 30 | 30 | 0 | 0 | 7 | 0.0951 / 3.0260 / 5.1047 / 7.1835 / 0.0000 | 9.0693 / 23.9689 / 30.6679 / 37.3669 / 0.1429 | 21 | 2.0853 / 4.3883 / 4.4562 / 5.0893 / 0.0000 | 6.7798 / 10.3729 / 11.2453 / 21.5594 / 0.0476 |
| 8e9bkF9q2cZqRpLqGNgimr19mhHarW7p1yvSreTC6qg6 | 29 | 26 | 2 | 1 | 9 | 2.5132 / 7.0613 / 8.7604 / 10.4596 / 0.0000 | 20.7463 / 40.8980 / 55.1950 / 69.4920 / 0.5556 | 10 | 2.9477 / 10.0348 / 11.0136 / 11.9924 / 0.0000 | 26.8886 / 37.1087 / 53.4581 / 69.8075 / 0.6000 |
| GknXGg8RsBa2Ka4osTGVzpTzNn5PjR7AYnFKDn66NtmC | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| Ds57hh7gpkrN5gHWvGEgUBHNorxbjwp94raJ3rbRrJk3 | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 9z332Pxs4xaz7CdE4sYPEHu9a9qrxcUTkbvMXVo1q1Q8 | 30 | 30 | 0 | 0 | 11 | 0.5088 / 2.8631 / 5.5264 / 8.1896 / 0.0000 | 31.3061 / 121.6047 / 174.0561 / 226.5076 / 0.5455 | 22 | 7.5522 / 27.5667 / 33.5375 / 35.3561 / 0.1818 | 19.3741 / 59.0635 / 110.8664 / 134.9733 / 0.5000 |
| 9QcSr3CnaXh6WCoFgv77WRZh99hKUjvMPEneJpaVpJD8 | 7 | 7 | 0 | 0 | 1 | 0.2164 / 0.2164 / 0.2164 / 0.2164 / 0.0000 | 2.9121 / 2.9121 / 2.9121 / 2.9121 / 0.0000 | 7 | 1.0989 / 2.8886 / 3.2345 / 3.5803 / 0.0000 | 8.6716 / 10.8525 / 11.0509 / 11.2492 / 0.0000 |
| 2p31Fmo5A5koaMVNWppXYZqA8S6wDCUzDcrmHF6ahH2p | 3 | 3 | 0 | 0 | 2 | 0.1163 / 0.1163 / 0.1163 / 0.1163 / 0.0000 | 2.6144 / 2.6144 / 2.6144 / 2.6144 / 0.0000 | 1 | 1.7372 / 1.7372 / 1.7372 / 1.7372 / 0.0000 | 9.2312 / 9.2312 / 9.2312 / 9.2312 / 0.0000 |
| 8bXzTJq3sNkzD8T1mXVCaMvg1D3CL1heYJBgSPM8WVow | 13 | 13 | 0 | 0 | 9 | 0.8331 / 3.0018 / 3.0018 / 3.0018 / 0.0000 | 4.6041 / 5.7550 / 5.7550 / 5.7550 / 0.0000 | 13 | 1.6381 / 3.6981 / 4.0867 / 4.0867 / 0.0000 | 5.7657 / 7.7034 / 8.1211 / 8.1211 / 0.0000 |
| ZXezTa6K1KEtbZwodqu6ScPWraVVdu1Y1AjotR5se5p | 30 | 0 | 30 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 6ZhJwthNyk4Qu7Cf3ymp9TSBcp8h1ZNMdfeD7LzsQmAB | 22 | 5 | 17 | 0 | 2 | 6.9765 / 12.4034 / 13.0818 / 13.7601 / 0.0000 | 46.3731 / 51.0414 / 51.6249 / 52.2085 / 1.0000 | 3 | 20.1760 / 23.4478 / 23.8568 / 24.2657 / 0.6667 | 38.8324 / 47.3625 / 48.4287 / 49.4950 / 1.0000 |
| 27xB5gydCM7LPcDuJA6oNShGTVSAeNjmi5r95uB5z2cK | 25 | 25 | 0 | 0 | 9 | 1.6235 / 3.1256 / 3.1256 / 3.1256 / 0.0000 | 2.1135 / 2.8899 / 2.8899 / 2.8899 / 0.0000 | 0 | — / — / — / — / — | — / — / — / — / — |
| 9kGPGogkW5TbjVtRNBY6XbBNRguH93sjnvmURZR6qGiL | 30 | 29 | 0 | 1 | 13 | 1.3367 / 4.7843 / 6.5040 / 8.1312 / 0.0000 | 2.9114 / 17.5606 / 24.9709 / 35.6086 / 0.0769 | 8 | 2.1843 / 2.8043 / 3.0510 / 3.2977 / 0.0000 | 2.5411 / 10.1003 / 12.8005 / 15.5007 / 0.0000 |
| EPzqisGz8Q9s1tLrgTXp8QZfdQSGwxLLFS998mr8d4v5 | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| HNwmr8L4saZfiXbqkvCccVYqCsadhFVVHs8jCn4sYTud | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 6bCFu4zFAnWUvQ12vdMRwtEH8bQVwbvEUx3AbdX7NA7V | 30 | 23 | 7 | 0 | 13 | 1.1230 / 5.4356 / 5.8447 / 6.2572 / 0.0000 | 45.7847 / 87.1094 / 94.6954 / 96.2588 / 0.8462 | 16 | 2.0381 / 17.9229 / 29.1930 / 41.4288 / 0.1250 | 52.6739 / 88.7081 / 94.3192 / 96.3380 / 0.8750 |
| CiDemZqZiVY4fx8Vhq8PB4YUyq6QSet7zqB1x3UNiPZA | 30 | 30 | 0 | 0 | 7 | 1.5433 / 7.0290 / 7.6052 / 8.1813 / 0.0000 | 15.6401 / 25.6615 / 32.6618 / 39.6620 / 0.1429 | 16 | 2.9247 / 10.7173 / 14.0850 / 20.4184 / 0.0625 | 15.3283 / 31.1100 / 35.3141 / 40.5027 / 0.2500 |
| FJwnuAqjMY1wUPXzc68bQ9ASqQb53QHB8MCa4iTqdDoL | 30 | 5 | 24 | 1 | 2 | 2.5767 / 4.3573 / 4.5799 / 4.8025 / 0.0000 | 158.4727 / 212.0898 / 218.7919 / 225.4940 / 1.0000 | 5 | 0.8973 / 3.6072 / 4.4160 / 5.2248 / 0.0000 | 92.3311 / 171.7276 / 198.0715 / 224.4154 / 0.8000 |
| AopLsufv1Y3DCjPJvf8D3txKTU8obfveR5ST6mSEyh4u | 30 | 26 | 4 | 0 | 12 | 2.1378 / 5.8283 / 13.4612 / 22.7638 / 0.0833 | 14.9309 / 35.2486 / 47.9088 / 63.3093 / 0.5000 | 13 | 8.6725 / 12.4735 / 17.9060 / 25.9289 / 0.0769 | 28.9932 / 67.9690 / 74.1270 / 74.1406 / 0.5385 |
| 5d59ZyLJqssR9t5aR5CUUNd8QFLP3QjZGLePoSBLGdtx | 30 | 14 | 16 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 5X6aRgy8uuff8xZk77F1XYtyiJJChpkSbkWoCZBFTgN4 | 9 | 9 | 0 | 0 | 6 | 0.2533 / 0.9068 / 1.0044 / 1.1020 / 0.0000 | 8.2517 / 25.7964 / 33.6422 / 41.4880 / 0.1667 | 9 | 0.2183 / 0.9314 / 1.0757 / 1.2200 / 0.0000 | 7.0376 / 16.1008 / 29.0351 / 41.9694 / 0.1111 |
| HANSS3wDJauvTw9Jd7izu63hhWtMCozrydzBkKAHv7Yx | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| FrQu49kEhbzvgAg6FmQCN2xrSDeh28bYimrDvGjP23iH | 25 | 25 | 0 | 0 | 6 | 0.1110 / 0.3165 / 0.3831 / 0.4497 / 0.0000 | 5.2220 / 9.4147 / 10.8614 / 12.3082 / 0.0000 | 9 | 0.4384 / 1.3885 / 1.3885 / 1.3885 / 0.0000 | 1.2756 / 8.5078 / 10.2237 / 11.9396 / 0.0000 |
| 2gJeokN2e2FkA7wSrPXgzBLmMUCk6hXQgiMPEmjEafZ4 | 3 | 3 | 0 | 0 | 1 | 1.8294 / 1.8294 / 1.8294 / 1.8294 / 0.0000 | 95.0541 / 95.0541 / 95.0541 / 95.0541 / 1.0000 | 1 | 99.6493 / 99.6493 / 99.6493 / 99.6493 / 1.0000 | 99.3283 / 99.3283 / 99.3283 / 99.3283 / 1.0000 |
| FjZqcxKwcZB59yUhB3zx3TzS6gQURQBALBWNPQgafEeh | 1 | 0 | 1 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| DRuMN2dTEwaRuKHJFgY2qKmYGd6wzevV9qo4NK14jF1w | 19 | 13 | 0 | 6 | 2 | 6.7862 / 10.9149 / 11.4310 / 11.9470 / 0.0000 | 6.2868 / 7.3930 / 7.5313 / 7.6695 / 0.0000 | 13 | 9.2531 / 84.2866 / 104.5277 / 115.8186 / 0.3077 | 13.4814 / 219.4078 / 319.2793 / 445.0107 / 0.3846 |
## post_hoc/v2

| Flow | Count |
|---|---:|
| wallets | 12 |
| wallets_complete | 11 |
| wallets_with_unknown_discovery | 0 |
| exceptions_discovered | 265615 |
| investigated | 315 |
| material_count | 270 |
| material_priced_tier_1_2 | 230 |
| material_indicative_usd | 193329.23574409488 |
| heldout | 206 |
| launch_second_excluded | 20 |
| non_launch | 186 |
| non_launch_priced | 184 |
| non_launch_refused | 0 |
| non_launch_range | 2 |
| with_market_truth | 104 |
| priced_with_market_truth | 104 |
| refused_with_market_truth | 0 |
| range_with_market_truth | 0 |
| by_tier.exact_trade | 58 |
| by_tier.nearest_trades | 206 |
| by_tier.candle_range | 18 |
| by_tier.could_not_determine | 33 |
| refusals_by_cause.launch_window | 17 |
| refusals_by_cause.not_indexed | 7 |
| refusals_by_cause.pre_coverage | 2 |
| refusals_by_cause.thin_evidence | 7 |
| method.cap_per_wallet | 40 |
| method.material_threshold_usd | 1 |
| method.tail_threshold_pct | 20 |
| method.blind_seconds | 2 |
| method.max_window_minutes | 30 |
| method.from_date | 20260515 |
| method.to_date | 20261205 |
| method.threshold.heldout_market_p50_max_pct_non_launch | 10 |
| method.threshold.heldout_n_min | 100 |
| method.threshold.material_exceptions_min | 20 |
| method.threshold.priced_tier_1_2_share_min | 0.5 |

| Comparison | Truth | Arm | n | Median % | p90 % | p95 % | Max % | >20% share | Mint median 95% | Wallet median 95% |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| unpaired | market | agent | 104 | 2.1420 | 6.0433 | 8.0177 | 20.9225 | 0.0096 | 1.3043–3.6270 | 1.6977–2.6198 |
| unpaired | market | naive | 75 | 21.4282 | 53.3208 | 68.3758 | 111.0759 | 0.5333 | 7.4740–30.3528 | 8.8396–30.4657 |
| unpaired | onchain | agent | 165 | 3.7996 | 9.1926 | 19.3322 | 39.7903 | 0.0485 | 2.8645–4.7757 | 2.7573–4.7702 |
| unpaired | onchain | naive | 125 | 11.8435 | 50.6004 | 60.7329 | 107.6855 | 0.4160 | 4.3071–28.7313 | 4.1597–27.1912 |
| paired | market | agent | 75 | 2.0253 | 5.1528 | 7.0406 | 20.9225 | 0.0133 | 1.0353–3.7793 | 1.0353–3.3410 |
| paired | market | naive | 75 | 21.4282 | 53.3208 | 68.3758 | 111.0759 | 0.5333 | 7.4740–30.3528 | 8.8396–30.4657 |
| paired | onchain | agent | 123 | 3.7996 | 9.7773 | 20.4324 | 39.7903 | 0.0650 | 2.6342–4.9550 | 2.6143–4.8679 |
| paired | onchain | naive | 123 | 11.8435 | 51.2739 | 60.9164 | 107.6855 | 0.4146 | 4.3104–29.0026 | 4.1639–25.8486 |

### per_cause

| Group | Held-out | Priced | Refused | Range | Market paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% | Onchain paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| launch_window | 20 | 0 | 20 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| normal | 149 | 147 | 0 | 2 | 50 | 1.8742 / 5.4631 / 8.9148 / 20.9225 / 0.0200 | 30.3528 / 62.2514 / 81.6525 / 111.0759 / 0.6600 | 99 | 3.7527 / 12.9093 / 20.6967 / 39.7903 / 0.0808 | 14.0639 / 53.5917 / 65.4535 / 107.6855 / 0.4646 |
| pool_not_in_index | 35 | 35 | 0 | 0 | 23 | 3.3410 / 4.8906 / 5.2814 / 6.8798 / 0.0000 | 7.4740 / 27.7422 / 27.7422 / 49.4835 / 0.3043 | 22 | 4.5578 / 7.2661 / 8.5253 / 8.5857 / 0.0000 | 8.3207 / 29.3148 / 30.6999 / 48.4993 / 0.2273 |
| suspect_pool | 2 | 2 | 0 | 0 | 2 | 0.8882 / 0.8882 / 0.8882 / 0.8882 / 0.0000 | 4.5462 / 4.5462 / 4.5462 / 4.5462 / 0.0000 | 2 | 1.5696 / 1.5696 / 1.5696 / 1.5696 / 0.0000 | 3.8275 / 3.8275 / 3.8275 / 3.8275 / 0.0000 |

### per_wallet

| Group | Held-out | Priced | Refused | Range | Market paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% | Onchain paired n | Agent median / p90 / p95 / max / >20% | Naive median / p90 / p95 / max / >20% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 98iLzmGrhYoMGD5c2erHoJBkRWfL7iN5Hf3NE8cNJNGe | 30 | 30 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 2 | 4.1800 / 4.5132 / 4.5548 / 4.5965 / 0.0000 | 2.4943 / 2.8507 / 2.8953 / 2.9398 / 0.0000 |
| 9eZmNfqjrUH7JBJLnSKBrqk9PYgDsrLBzCRzYz6mxL6J | 30 | 21 | 9 | 0 | 7 | 4.7829 / 5.0513 / 5.1719 / 5.2924 / 0.0000 | 5.0486 / 52.5563 / 76.7051 / 100.8538 / 0.2857 | 19 | 5.2120 / 8.5857 / 8.5909 / 8.6380 / 0.0000 | 4.5043 / 26.3453 / 54.4904 / 107.6855 / 0.1579 |
| 8effSDFjAZEG1issx37JRCEYM5TgiBPAxgyaUBcu4ftt | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 5x4pPF8hCwQmz4cKEQftxgvqqjMXhyqyVvE33rH8EY16 | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| 1nc1nerator11111111111111111111111111111111 | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| CwUHN4zTn5wiEYoZjsP4FrDvAT9heDWewCTQjhgwhJqS | 30 | 25 | 4 | 1 | 2 | 3.8158 / 6.4732 / 6.8054 / 7.1376 / 0.0000 | 21.1045 / 30.3855 / 31.5456 / 32.7057 / 0.5000 | 25 | 2.5322 / 7.1009 / 8.3904 / 10.2510 / 0.0000 | 1.9370 / 34.5318 / 35.5059 / 40.0963 / 0.2000 |
| EJa8hKLxkSBvxT5ipKPyTfAvQCoSVUP87YoicTeuZ5xp | 26 | 24 | 2 | 0 | 19 | 2.0253 / 3.5821 / 4.5139 / 4.5139 / 0.0000 | 8.8396 / 27.7422 / 34.2195 / 92.5153 / 0.3684 | 8 | 3.3859 / 5.9134 / 7.9619 / 10.0103 / 0.0000 | 29.3148 / 53.4011 / 79.8007 / 106.2003 / 0.6250 |
| HTtAfcqjdxtZSznHPNfREcphmvKaKUsqT1WjsT95dKum | 30 | 27 | 2 | 1 | 14 | 1.0139 / 4.3589 / 5.8691 / 6.8798 / 0.0000 | 22.6330 / 48.7192 / 50.2237 / 51.5983 / 0.5714 | 23 | 3.0033 / 6.1085 / 7.2500 / 7.4279 / 0.0000 | 16.4231 / 47.8371 / 51.6026 / 59.2656 / 0.4348 |
| 54QZw1qALypA9xq72TsKv3fSKs6dZmZozBtXc5eopVdu | 30 | 27 | 3 | 0 | 18 | 1.4508 / 4.0675 / 4.1170 / 4.3973 / 0.0000 | 30.6129 / 43.2614 / 43.2728 / 43.3372 / 0.5556 | 20 | 3.0840 / 4.7916 / 5.7676 / 7.4087 / 0.0000 | 24.8156 / 42.0681 / 42.3276 / 42.3276 / 0.5500 |
| GgbCFRHHAPv5i1fqt1D1buf8FPNA31oKrkZvXDyZymsT | 30 | 30 | 0 | 0 | 15 | 3.7793 / 12.3323 / 15.8256 / 20.9225 / 0.0667 | 35.6862 / 68.3758 / 81.1858 / 111.0759 / 0.8000 | 26 | 7.5964 / 23.4671 / 25.4859 / 39.7903 / 0.3077 | 29.2993 / 67.2373 / 69.5718 / 105.1386 / 0.6538 |
| 3tQsMZJogTLCyJ2YLi9YLCSJ6aVNeFKyBVdh8JJhmZ9U | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |
| GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL | 0 | 0 | 0 | 0 | 0 | — / — / — / — / — | — / — / — / — / — | 0 | — / — / — / — / — | — / — / — / — / — |

## Claims needing reconciliation

Arithmetic mismatches:

README claims whose text is missing from README.md:

