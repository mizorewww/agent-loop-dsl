---
id: harbor
slug: /guides/harbor
title: Evaluate on Harbor
description: Run FrontierHarness Eval tasks locally in Docker containers using the dslh Harbor adapter.
---

The `harbor/` directory integrates `dslh` with [Harbor](https://pypi.org/project/harbor/) to run [FrontierHarness Eval](https://frontierharness.org) (`frontier-harness-eval/frontier-harness-eval@v1.1.0`) in local Docker containers:

```bash
bun run build:linux
harbor/run.sh oracle
STYLE=pi WINDOW=65536 harbor/run.sh smoke 'terminal-bench/regex-log'
```

## Prerequisites and Setup

1. Install Harbor via `uv` and verify Docker (or OrbStack) is running:

   ```bash
   uv tool install harbor
   docker info
   ```

2. Cross-compile the standalone Linux `dslh` binaries (`dist/dslh-linux-x64` and `dist/dslh-linux-arm64`), which embed QuickJS Wasm and the `codemode` worker:

   ```bash
   bun run build:linux
   ```

3. Copy `.env.example` to `.env` at the repository root, and set the endpoint, key and model description there. The values below are the ones our experiments use; the endpoint is Ollama Cloud. The [CLI reference](../reference/cli-and-logs) explains each `DSLH_MODEL_*` variable. `harbor/run.sh` and `harbor/dslh_agent.py` pass these variables into the container process environment at runtime instead of writing API keys into job config JSON files or `dslh-params.json`:

   ```ini title=".env"
   OPENAI_BASE_URL=https://ollama.com/v1
   OPENAI_API_KEY=your-api-key
   DSLH_MODEL=deepseek-v4.1-flash:1017
   DSLH_MODEL_CONTEXT_WINDOW=1048576
   DSLH_MODEL_MAX_TOKENS=131072
   DSLH_MODEL_REASONING=on
   DSLH_MODEL_THINKING_LEVELS=xhigh=xhigh,max=max
   DSLH_MODEL_PRICE_INPUT=0.30
   DSLH_MODEL_PRICE_CACHED_INPUT=0.006
   DSLH_MODEL_PRICE_OUTPUT=1.20
   ```

## Run Smoke Tests and Grids with `harbor/run.sh`

`harbor/run.sh` wraps common single-task and multi-task workflows:

```bash
# Run the reference solution on terminal-bench/regex-log to verify Docker
harbor/run.sh oracle

# Test the adapter upload and log collection without making model calls
harbor/run.sh stub

# Run one task with a real model and style
MODEL=deepseek-v4.1-flash:1017 STYLE=codex WINDOW=65536 harbor/run.sh smoke '*/fix-git'

# Run the first 10 tasks with 4 concurrent containers
STYLE=pi CONCURRENCY=4 harbor/run.sh tasks 10

# Sequential style x window grid
STYLES="pi codex" WINDOWS="65536 131072" N_TASKS=5 ATTEMPTS=1 CONCURRENCY=4 harbor/run.sh grid
```

Environment variables accepted by `harbor/run.sh`:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `MODEL` | `$DSLH_MODEL` | Model ID passed to `dslh --model`. |
| `STYLE` / `STYLES` | `pi codex claude-code swe-agent gemini-cli plan-execute` | Single style (`smoke`, `tasks`) or space-separated list (`grid`); also accepts `swe-agent-bounded`, `none`, `truncate`, `pi-codemode`, `swe-agent-codemode`. |
| `WINDOW` / `WINDOWS` | `131072` / `131072 65536 1048576` | Single window or space-separated list for `grid`. |
| `FUEL` | `dslh` default (`3000`) | Optional `--fuel` override. |
| `TOOLS` | style default | Optional `--tools` override (`direct`, `codemode-on`, `codemode-only`). |
| `BOUNDED` | unset (faithful) | Optional `--bounded` ceiling (`<= 1` fraction or `> 1` tokens). |
| `ATTEMPTS` | `1` | Trials per task (`harbor -k`). |
| `CONCURRENCY` | `2` | Parallel container trials (`harbor -n`). |
| `TASKS` / `N_TASKS` | all tasks | Space-separated task globs (`-i`) or task count limit (`-l`). |
| `JOBS_DIR` | `<repo>/jobs` | Output directory for Harbor job results (viewable via `harbor view jobs`). |
| `EXTRA` | empty | Extra flags forwarded to `harbor run` (for example, `--verifier-timeout-multiplier 3`). |

## Share One Concurrency Pool with `harbor/job_config.py`

Sequential `run.sh grid` jobs wait for the slowest task of one style before starting the next style. For larger evaluations, `harbor/job_config.py` generates a single Harbor `JobConfig` containing all `(window, style, bounded)` combinations so they share one worker pool:

```bash
set -a; source .env; set +a

uv run --no-project harbor/job_config.py \
  --job-name exp-w64k \
  --jobs-dir jobs \
  --model "$DSLH_MODEL" \
  --styles pi codex claude-code swe-agent gemini-cli plan-execute \
  --windows 65536 \
  --bounded none 0.6 \
  --thinking max \
  --concurrency 8 > /tmp/exp-w64k.json

PYTHONPATH=harbor harbor run -c /tmp/exp-w64k.json -y
```

`job_config.py` reads `OPENAI_BASE_URL` from the current environment and adds its host to `"extra_allowed_hosts"` (override with `--allow-host`; `ollama.com` in our experiments) so tasks with `allow_internet = false` (such as `batched-eval-parity`) can still reach the model endpoint, and sets `verifier_timeout_multiplier` to `3.0` by default (if `--jobs-dir` is omitted, it defaults to `/tmp/research/self-mod-agent-dsl/jobs`).

## Summarize Results with `analysis/summarize.py`

Each completed trial writes Harbor's `result.json` alongside `<trial>/agent/dslh/{summary.json,events.jsonl}`. Aggregate one or more job directories into CSV and Markdown tables:

```bash
uv run --no-project analysis/summarize.py jobs/exp-w64k --out /tmp/exp-summary
```

This writes `per_style.md`, `per_style.csv`, `trials.csv`, `matrix.csv`, and `tasks.md` into `/tmp/exp-summary`. While a job is still running, pass `--progress --expected <total_trials>` to check completion counts and cumulative token cost.

Reports group trials by model, thinking level, style and window, then keep the latest `--attempts` scored runs per full task name. Supply separate job directories for pilot and formal results.

`trials.csv` and `per_style.csv` separate planning (`plan_cost`), summarization (`comp_cost`) and online requests excluding replay (`live_cost`). Total cost covers the whole trajectory. The `spent` figure in `--progress` includes online calls from all attempts, including infrastructure failures. Older logs lack purpose labels, so summary cost is inferred from event order and planning cost cannot be isolated.

## Container Notes

- The Harbor adapter (`harbor/dslh_agent.py`) invokes `--style` on the compiled `dist/dslh-linux-*` binary inside the container (to evaluate a custom `Program` in Harbor, register it in `src/styles/` and re-run `bun run build:linux`).
- FrontierHarness v1.1 task images are `linux/amd64` (Debian/Ubuntu glibc). On Apple Silicon Macs they run under Rosetta/QEMU emulation, and `dslh_agent.py` automatically selects `dist/dslh-linux-x64` after checking `uname -m` inside the container.
- Task verifiers download `uv` and CPython inside the container at grading time; keep `--verifier-timeout-multiplier 3` on slower networks so verifier setup does not time out.
