# Fixed-planner distillation experiment

Everything under `src/g6/` uses Node 22's native TypeScript support and no npm dependencies. Existing planner rules, tools, prompts and validators are unchanged. Network collection, hosted inference and GPU execution are coordinator steps. Run the following from the repository root.

## 1. Build inputs

```bash
mkdir -p out && gunzip -c test/fixtures/g6_rows.jsonl.gz > out/g6_rows.jsonl
node src/g6/inputs.ts --rows out/g6_rows.jsonl --out g6/data
```

The checked-in output contains one deterministic paste per real row, with provenance `id`, `wallet`, `mint`, `row_id`, `kind`, and a `hard` flag. Seed: `g6-fixed-planner-2026-12-05`. Prices are the original batch's positive point prices; high/low quotes multiply/divide those prices by three. “Consistent” describes construction against that batch price; it does not override the new investigation's verdict. CSV inputs preserve the amount and timestamp; ticker inputs contain no mint. Symbols that the existing parser cannot accept use another eligible kind. Hard cases are batch refusals or ambiguous-symbol ticker inputs (26.6% of all inputs).

| Kind | Train | Held-out | Excluded |
| --- | ---: | ---: | ---: |
| transaction | 418 | 42 | 9 |
| csv_mint | 408 | 45 | 17 |
| csv_ticker | 116 | 15 | 6 |
| quote_mint_consistent | 204 | 42 | 6 |
| quote_mint_high | 176 | 30 | 4 |
| quote_mint_low | 170 | 27 | 4 |
| quote_ticker | 80 | 13 | 2 |
| Total | 1,572 | 214 | 48 |

Held-out is 12.0% of the 1,786 retained inputs. There are 1,834 source rows, 37 represented wallets and 600 mints. The split holds out whole wallets and excludes training rows sharing any held-out mint. `split.json` lists all three groups; teacher collection skips excluded ids. `manifest.json` records counts and source/split hashes.

SHA256 of the exact `split.json` bytes, including final newline:
`04a2e6d93f6e4160d3809133e9a269cef4d5d07c7e0e330f115f42ab2082844b`.

## 2. Collect and export the teacher

Use the existing CoinGecko/RPC environment configuration. A live run records HTTP answers, including cache hits, and saves an atomic JSON result per input. It never uses a hosted model.

```bash
node src/g6/teacher.ts --inputs g6/data/inputs.jsonl --split g6/data/split.json --out out/g6/teacher --record out/g6/recording
```

Replay from that recording, or another complete compatible recording:

```bash
node src/g6/teacher.ts --inputs g6/data/inputs.jsonl --split g6/data/split.json --out out/g6/replayed --fixtures out/g6/recording
```

Rerun the same command to skip saved ids. `--limit N` limits newly attempted inputs. Input changes under a saved id fail. Missing evidence or a scripted replay disagreement leaves that id unsaved, records its reason under `errors/`, and continues collection. A run with failures exits nonzero; repair the evidence and resume. Successful retries clear their old error records.

```bash
node src/g6/teacher.ts --export --inputs g6/data/inputs.jsonl --split g6/data/split.json --runs out/g6/teacher --out g6/data
```

Export requires all retained ids unless explicitly given `--allow-partial`. It produces `train.jsonl`, `heldout.jsonl`, `steps_heldout.jsonl` and a coverage report `export.json`.

The saved result is from `ask(..., planner: 'fixed')`. A second canonical resolver pass observes its public choices. Those choices are replayed through the real `ask` model interface by a scripted, zero-cost model client. This captures the exact system/user messages, tool schemas, compact tool results and final finish. HTTP answers are memoized across passes; live recording also captures any additional automatic initialization requests needed by the model path. No inference service is called. `teacherTrace` preserves the recorded investigation transcript.

Automatic parsing, initial ticker resolution, classification, successful scaling, no-transaction counter-leg no-ops, nested cache fills and post-result quote-source work are not model choices. Failed scaling is explicitly shown. The call budget is enforced, never extended. Each triage/investigation phase becomes its own chat example because their prompts and `finish` schemas differ. Triage ends with `{mint}`, investigation with `{proposed_outcome,memo}`. Early deterministic refusals before any model request have no model seat; their saved ids are listed in `automatic_without_model_seat` instead of receiving invented training calls.

Training lines contain exactly `{messages, tools}`. Held-out step lines contain `{id, step, kind, phase, messages, tools, force_finish, expected: {name, arguments}}`. Step numbers start at zero and continue across phases within an input. Messages stop immediately before the target assistant turn. No target answer is included in the prefix.

## 3. Score predictions

Prediction lines: `{id, step, message, latency_ms}`. `message` is the raw assistant message in OpenAI format. Optional `error`, `cost_usd` and `raw_text` fields support failed attempts and native Qwen output.

```bash
node src/g6/score.ts --steps g6/data/steps_heldout.jsonl --predictions out/g6/openai.jsonl --out out/g6/openai-score
node src/g6/score.ts --steps g6/data/steps_heldout.jsonl --predictions g6/predictions/base.jsonl --out out/g6/base-score
node src/g6/score.ts --steps g6/data/steps_heldout.jsonl --predictions g6/predictions/adapter.jsonl --out out/g6/adapter-score
```

Each writes `.json` and `.md`. Metrics are overall and per input kind. Validity requires one known function call, valid JSON arguments, the complete tool schema, nonempty bounded reason, and finish when forced. No coercion or repaired JSON. Same-tool and same-arguments credit require a valid call. Argument normalization sorts object keys and `mints` sets and removes only top-level `reason` and `memo` prose; every decision-bearing value remains exact, including numbers. Memo/reason schema validation still applies. `finish_cause` and the stricter `finish_outcome` use investigation finishes only; triage mint selection is scored by same-arguments. Point outcomes have expected cause `null`, so always inspect finish-outcome accuracy too.

Missing predictions count as invalid and incorrect. Duplicate/unknown ids and invalid latencies fail. Latency mean and nearest-rank p90 use attempted steps only; failures with recorded latency remain included. Step accuracy measures imitation on teacher histories, not closed-loop outcome accuracy. The unchanged verifier remains necessary.

## 4. Hosted arm

Configure `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_INPUT_USD_PER_M`, `OPENAI_OUTPUT_USD_PER_M` and `COST_CAP_USD` using the existing client. The coordinator chooses the model and actual token prices.

```bash
node src/g6/predict_openai.ts --steps g6/data/steps_heldout.jsonl --out out/g6/openai.jsonl --limit 20
node src/g6/predict_openai.ts --steps g6/data/steps_heldout.jsonl --out out/g6/openai.jsonl
```

The process-wide cap is reserved/enforced by `OpenAIModel`. A cap-blocked step is left unsaved and resumable. Attempted HTTP/model failures are saved as invalid predictions, so retries cannot silently erase failures. Limits apply to new steps. Use a fresh output file for a different model, dataset or configuration; resume by id/step assumes those remain fixed.

## 5. Colab L4 script

Upload `g6/qlora.py`, `g6/data/train.jsonl`, and `g6/data/steps_heldout.jsonl` preserving those paths. Select an L4 GPU. No keys, Drive mounts, external datasets or inference APIs are needed. Downloads are limited to pinned packages and the public model/tokenizer. Run each command in its own Colab cell; restart the runtime after installation if Colab already imported these packages.

```python
!python g6/qlora.py install
```

Day-one gate, before committing to training: prints one fully rendered real transcript and verifies native `<tool_call>` and `<tool_response>` delimiters. Review the printed arguments/results.

```python
!python g6/qlora.py check --train g6/data/train.jsonl
!python g6/qlora.py train --train g6/data/train.jsonl --adapter g6/adapter --max-length 8192 --epochs 1
!python g6/qlora.py predict --steps g6/data/steps_heldout.jsonl --adapter g6/adapter --out g6/predictions --max-length 65536
```

Default model: `Qwen/Qwen3-4B-Instruct-2507`, overridable with `--model`. Packages are pinned in the script. NF4 double quantization, BF16, LoRA rank 16 on attention/MLP projections, two epochs, batch 1, accumulation 8, gradient checkpointing, and a 4,096-token training context target an L4's 24 GB. Assistant text/tool calls alone receive loss; system/user/tool tokens are masked using template offsets. Prefix consistency assertions stop training if the actual template cannot support that masking. Complete overlength chats are counted and excluded, never truncated past their final target. Adapter training metadata is saved beside its weights. These GPU settings have not been executed in this offline environment.

Prediction loads the 4-bit base once with the saved adapter and, per step, writes the adapter prediction and then the base prediction (same weights, adapter switched off), so a run cut short still leaves paired predictions. Each arm resumes independently; `--limit N` limits new steps per arm. Native XML/JSON calls are parsed into OpenAI messages without repair; malformed/no/multiple calls remain scorer failures. Raw text is retained. Contexts exceeding `--max-length` are explicit invalid predictions for both arms. Latency includes synchronized generation/parsing, excludes loading/tokenization and includes the first cold generation; the hosted client's latency includes its request. Qwen uses greedy native generation, with no grammar forcing of finish; the scorer still enforces the recorded forced-finish requirement.

Offline verification:

```bash
node --test test/
node test/g6.test.ts
```

The G6 tests cover real-row determinism/disjointness/parsing, fake-fetch recording and fixture replay, phase-specific transcripts, export/resume, handmade scoring predictions, fake hosted fetches/caps, and the pure Qwen parser using system `python3` without GPU imports.

## Results (2026-12-05)

Teacher: 1,777 of 1,786 split inputs collected live (9 dropped: a tool step returned an error), exported to 1,431 train chats and 677 held-out steps. Fixed subsets by sha256 order (`python3 g6/sample.py --data <export dir>`, manifest in `results/sample.json`): 600 train chats of at most 22,000 characters (579 fit 8,192 tokens), 232 held-out steps from 65 chats for the Qwen arms, and the first 108 of them (30 chats) for the hosted arm. Qwen3-4B-Instruct-2507, NF4, LoRA r 16, one epoch (loss was 0.014 by epoch 0.35), one Colab L4. Predictions with `--max-length 65536`: 85 of the 232 steps carry a 200-pool list and need 32k-36k tokens.

| Arm, steps | Valid call | Same tool | Same args | Finish cause | Mean s | p90 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Fine-tuned, 232 | 100.0% | 92.2% | 90.9% | 98.1% | 18.9 | 43.7 |
| Base, 232 | 68.1% | 9.9% | 6.5% | 1.9% | 13.2 | 23.8 |
| Fine-tuned, 108 | 100.0% | 90.7% | 90.7% | 100.0% | 19.9 | 43.8 |
| Hosted model, 108 | 98.1% | 12.0% | 9.3% | 11.5% | 1.4 | 2.1 |

"Same tool" and "finish cause" measure agreement with the fixed planner's path, not planning quality: the hosted model follows its own path (it classifies a transaction that a quote does not have, and checks the quote again where the planner finishes); the deterministic validator adds any skipped check in either case. Fine-tuned latency: 6.8 s mean on short non-finish steps, 15.8 s on short finish steps (long proposed outcome), 35.9 s on the 32k-36k-token steps (HF generate, NF4, adapter not merged).

Decision: not adopted for the planner seat. It clears the base-model margin by far, but the predeclared limit of 15 s per quantised step fails on this serving path, and closed-loop metrics (calls per case, false-price rate) were not run. What would change it: merged weights on a faster server and a shorter pool list in the prompt.

## Needs coordinator decision

- Confirm the 48-row mint embargo and accept source-wallet/source-mint grouping. Candidate lists and shared market evidence can mention assets outside an example's provenance group; decide whether an additional evidence-content leakage audit is required.
- Confirm argument scoring excludes reason/memo prose and that triage finishes use identity accuracy; both full-outcome and cause accuracy are provided for investigation finishes.
- Review automatic refusals and export coverage after collection. Quote construction uses historical batch prices, which need not equal a fresh live investigation's price.
- Pass the template check, confirm model revision and L4 memory fit, and review excluded overlength counts before training. Choose hosted model/rates/cap and decide how to compare forced-finish and cold-start latency behavior across inference backends.
