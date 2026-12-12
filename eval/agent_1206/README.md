# Model runs, 2026-12-06

- `planners_rows.csv`, `planners_summary.json`, `planners_universe.json`: fixed planner vs model on the same rows.
  The universe is 3 of the 7 wallets of the sealed fresh day `eval/fresh/2026-12-05/universe.json`, with caps of
  8 investigated and 6 held-out rows per wallet to fit the model budget (process cost cap $0.08).
- `messy_rows.csv`, `messy_rounds.json`: messy-input rounds 1, 2a and 2b, every input and outcome, with the
  expectations written before each round. Round 2b is the current code.
- Model: gpt-5.6-luna, reasoning effort none; cost from recorded tokens at $0.20 / $1.20 per million input / output.
- Derived values only; no raw API responses.
