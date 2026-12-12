# Before-only evaluation

Call cap reached: false. Resume with the same command; completed event ids are reused.
Nearest trades: 60, 300, 1800 seconds before the event; strictly before event −2 seconds, own transaction excluded. v2 evidence/unit checks; minimum 3 of nearest 5, max/min ≤1.5. No event candle fallback. Pool metadata and historical account configuration are available at scoring time, so this is a trade-time restriction, not a reconstruction of historical API availability.
Counts and errors below exclude launch rows; n is the full selected held-out denominator. Missing truth remains missing. Each run stays separate.

| Run | n | Scored | Launch excluded | Priced | Refused | Range | Comparison | Arm | Truth n | Median % | p90 % | >20% share |
|---|---:|---:|---:|---:|---:|---:|---|---|---:|---:|---:|---:|
| sealed/v1 | 390 | 390 | 91 | 251 | 48 | 0 | all | before_only | 133 | 2.3388 | 8.9855 | 0.0226 |
| sealed/v1 | 390 | 390 | 91 | 251 | 48 | 0 | paired | before_only | 133 | 2.3388 | 8.9855 | 0.0226 |
| sealed/v1 | 390 | 390 | 91 | 251 | 48 | 0 | paired | two_sided | 133 | 1.4262 | 6.9226 | 0.0075 |
| sealed/v2 | 206 | 206 | 20 | 175 | 11 | 0 | all | before_only | 99 | 2.9876 | 7.9008 | 0.0202 |
| sealed/v2 | 206 | 206 | 20 | 175 | 11 | 0 | paired | before_only | 99 | 2.9876 | 7.9008 | 0.0202 |
| sealed/v2 | 206 | 206 | 20 | 175 | 11 | 0 | paired | two_sided | 99 | 2.1645 | 6.4569 | 0.0101 |
| post_hoc/v1 | 487 | 487 | 114 | 321 | 52 | 0 | all | before_only | 167 | 1.5330 | 8.1667 | 0.0180 |
| post_hoc/v1 | 487 | 487 | 114 | 321 | 52 | 0 | paired | before_only | 167 | 1.5330 | 8.1667 | 0.0180 |
| post_hoc/v1 | 487 | 487 | 114 | 321 | 52 | 0 | paired | two_sided | 167 | 1.1731 | 6.2587 | 0.0060 |
| post_hoc/v2 | 206 | 206 | 20 | 175 | 11 | 0 | all | before_only | 99 | 2.9876 | 7.9008 | 0.0202 |
| post_hoc/v2 | 206 | 206 | 20 | 175 | 11 | 0 | paired | before_only | 99 | 2.9876 | 7.9008 | 0.0202 |
| post_hoc/v2 | 206 | 206 | 20 | 175 | 11 | 0 | paired | two_sided | 99 | 2.1645 | 6.4569 | 0.0101 |
