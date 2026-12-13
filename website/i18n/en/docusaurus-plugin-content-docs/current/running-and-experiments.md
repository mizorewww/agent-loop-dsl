---
id: running-and-experiments
slug: /running-and-experiments
title: Experiments
description: Controlled benchmark design on FrontierHarness Eval, preliminary development findings, and current pilot status.
---

This page documents the experimental design used to compare compaction strategies under controlled conditions, along with preliminary engineering observations and current run status. For hands-on CLI and container usage, see [Record and Replay a Run](./guides/record-and-replay) and [Evaluate on Harbor](./guides/harbor).

```python title="Controlled experiment matrix (harbor/job_config.py)"
# Fixed across every cell:
#   dataset  = "frontier-harness-eval/frontier-harness-eval@v1.1.0"  # 62 tasks
#   model    = "deepseek-v4.1-flash:1017"
#   thinking = "max", fuel = 3000, system = CODING_AGENT
#   tools    = [bash, read, edit, write]  # direct tool calls
#
# Varied across cells:
#   style    in ["pi", "codex", "claude-code", "swe-agent", "gemini-cli", "plan-execute"]
#   window   in [65536, 1048576]          # tight compaction window vs 1M control
#   bounded  in ["none", 0.6]             # faithful upstream behavior vs hard ceiling
```

## Experimental Design

Existing coding harnesses bundle different system prompts, tool implementations, retry loops, and context compactions together, making it impossible to tell whether a benchmark gap comes from compaction or from tool engineering.

Our evaluation holds the model, prompt, and tools constant across every run and varies only the built-in `Program` (style) context policy:

- **Benchmark**: [FrontierHarness Eval](https://frontierharness.org) `v1.1.0` (`62` terminal coding tasks run in per-trial Docker containers via Harbor).
- **Model & reasoning**: `deepseek-v4.1-flash:1017` on Ollama Cloud's OpenAI-compatible API with `thinking: "max"` and `fuel: 3000`.
- **Shared model, prompt, and tools**: Identical `CODING_AGENT` prompt and `pi-coding-agent` tools (`bash`, `read`, `edit`, `write`); alongside the six core styles, the repo also includes `none` (no compaction) and `truncate` (no-LLM truncation baseline).
- **Window pairing**: Pairing `--window 65536` (`64K`, where multi-step tasks regularly cross compaction thresholds) with `--window 1048576` (`1M`, where compaction rarely triggers) isolates degradation and cost savings attributable to compaction.
- **Metrics (`analysis/summarize.py`)**:
  - **Scored vs infra trials**: A trial is *scored* when the verifier produces a reward, or when the agent itself fails (`NonZeroAgentExitCodeError` after starting, `AgentTimeoutError`, context/output length errors, `context_overflow`, `out_of_fuel`, counted as reward `0` when no reward exists). Trials failing due to Docker setup, verifier timeout or missing reward, agent never starting (no `summary.json` and 0 `llm` events), or model API 5xx/`429`/network outages are classified as *infra* and excluded whenever a scored run exists.
  - **Cost**: Uses per-call logged cost from `events.jsonl` (or recomputes via `--price-*` / `DSLH_MODEL_PRICE_*` at `deepseek-v4.1-flash` pricing: `$0.30` / 1M uncached input, `$0.006` / 1M cached input, `$1.20` / 1M output), separating main-loop LLM cost from tool-free summary `llm` calls immediately preceding non-`view` `compaction` events.
  - **Contract health**: `no-shrink` and `thrash` violation counts, `boundedFallbacks`, and `meanPostFraction`.

## Preliminary Findings from Smoke Runs

Single-task smoke tests during implementation surfaced three concrete behaviors now tracked by the telemetry:

1. **Faithful compaction thrash (`pi` at 16K)**: On a tight `16_384`-token window, `pi` compacted from `12.7K` down to `11.9K` tokens against a `12.3K` trigger, leaving the context inside the 5% anti-thrash margin and firing `compaction-violation` (`kind: "thrash"`).
2. **Why `keepNewest` preserves the latest turn**: An early prototype of `bounded()`'s fallback dropped history down to `[task, note]` alone. On a real task, losing the most recent turn caused the agent to re-read the same large file 9 times across 18 turns. Keeping the newest turn (with binary-searched character truncation across oversized `toolResult`s when necessary) eliminated the repeat-read loop.
3. **Unfiltered `codemode` output**: In smoke runs with `deepseek-v4.1-flash:1017`, `codemode` scripts printed nested tool outputs almost verbatim (`outputToNestedRatio` near `1.0`), saving tool-round-trip turns without reducing context size yet.

## Pilot Status

No comparative claims across styles are made yet:

- **`pilot-v1` (paused)**: Launched at `--window 65536` (`thinking: max`, commit `1571b92`) prior to adding `codemode` and `bounded()`, then paused by user request to land those features. Across the two short tasks that finished grading before pause (`log-summary-date-ranges` and `fix-git`, `12` scored trials total), all scored runs passed (`12/12`), with peak context under `29K` tokens and `0` `remember` compactions (`swe-agent`'s sliding `view` mask showed ~`40.5%` cache hit vs `81%` to `91.5%` on append-only turns; only the longer `batched-eval-parity` task triggered multiple compactions before cancellation). Running two overlapping jobs (~20 concurrent containers) also triggered HTTP `429` rate limits.
- **`pilot-v2` (running)**: Currently running at `--window 65536` (`thinking: max`, `fuel: 3000`, commit `44235d1`) across all 62 FrontierHarness tasks and the six core styles (`pi`, `codex`, `claude-code`, `swe-agent`, `gemini-cli`, `plan-execute`) in a single shared-pool job capped at `n_concurrent_trials = 8`. Results will be published once the full job finishes grading.
