---
id: running-and-experiments
title: Running, logs, and experiments
sidebar_position: 7
---

Alongside its TypeScript API, the repository includes command-line tooling for single-task debugging, offline trace replay, and containerized benchmark sweeps. You can run `dslh` against a local directory, inspect structured event logs and session transcripts, or replay recorded runs without network access. For multi-task benchmarks, the Harbor adapter in `harbor/` uploads a standalone Linux binary into isolated Docker containers (lightweight virtualized Linux environments) so every task runs reproducibly.

## Building and running the dslh CLI

For local work after `bun install`, you can invoke `bun src/cli.ts` directly from source. When targeting Docker benchmark containers that do not have Bun or Node installed, `bun run build` compiles a native single-file executable and `bun run build:linux` cross-compiles standalone `dist/dslh-linux-x64` and `dist/dslh-linux-arm64` binaries. Two build details keep code mode working inside compiled binaries: `src/lib/sandbox.ts` embeds the QuickJS WebAssembly binary with `with { type: "file" }`, and `package.json` compiles `src/codemode-worker.ts` as a second entrypoint under `--root .`.

Model selection via `--model` accepts two formats. Passing `provider/id` looks up a model in `pi-ai`'s built-in catalog and reads that provider's standard API credential from the environment. Passing a bare model ID (or `ollama/<id>`) connects to the OpenAI-compatible endpoint configured by `--base-url`, `OLLAMA_BASE_URL`, or `OPENAI_BASE_URL` (defaulting to `https://ollama.com/v1` and reading `OLLAMA_API_KEY` or `OPENAI_API_KEY`). On reasoning models, `src/pi.ts` sets `thinkingLevelMap` so `--thinking xhigh` and `--thinking max` are sent verbatim as `reasoning_effort` instead of being clamped down to `high`.

```bash
# Build native and Linux standalone binaries
bun run build
bun run build:linux

# Run one task with bounded compaction enabled, recording IO to trace.json
bun --env-file=.env src/cli.ts \
  --style claude-code \
  --model deepseek-v4.1-flash:1017 \
  --instruction task.md \
  --cwd ./repo \
  --window 65536 \
  --thinking max \
  --bounded 0.75 \
  --log runs/claude-code-demo \
  --record runs/claude-code-demo/trace.json

# Replay that exact run offline with zero network or shell execution until any divergence
bun src/cli.ts \
  --style claude-code \
  --instruction task.md \
  --window 65536 \
  --replay runs/claude-code-demo/trace.json
```

| Flag / exit code | Default | Description |
| :--- | :--- | :--- |
| `--style <name>` | One required | Built-in style: `pi`, `codex`, `claude-code`, `swe-agent`, `gemini-cli`, `plan-execute`, `pi-codemode`, `swe-agent-codemode` |
| `--program <file.ts>` | One required | Path to a custom program exporting `default: Program` or `program(dsl): Program` |
| `--instruction <file>` | Required | File holding the task prompt text |
| `--model <spec>` | `glm-5.3-flash` | Bare ID on the OpenAI-compatible Ollama endpoint, or `provider/id` from `pi-ai`'s catalog |
| `--window <N>` | `131072` | Context window in tokens that compaction triggers measure against |
| `--fuel <N>` | `3000` | Maximum external `io` calls allowed before `OutOfFuel` |
| `--thinking <level>` | `max` | Reasoning effort (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) applied to every model call |
| `--tools <mode>` | Style default | Override tool exposure: `direct`, `codemode-on`, or `codemode-only` |
| `--bounded <limit>` | Off (faithful) | Wrap the style's `remember` phase in `bounded()` (`<= 1` window fraction, `> 1` tokens) |
| `--log <dir>` | Disabled | Directory where `events.jsonl`, `summary.json`, and `session/` are written |
| `--cwd <dir>` | Current dir | Working directory for `bash`, `read`, `edit`, and `write` |
| `--record` / `--replay` | Disabled | Write `IOLog` to a JSON file, or replay deterministically from a recorded JSON file |
| Exit `0` / `2` / `130` / `1` | None | `0` finished (`completed` or `context_overflow`); `2` out of fuel; `130` interrupted; `1` error; `64` bad CLI usage |

## Log directory files and summary metrics

Passing `--log <dir>` produces three artifacts inside `<dir>`. First, `events.jsonl` uses JSONL format (one standalone JSON object per line) stamped with elapsed milliseconds `t`, recording run startup (`start`), model usage and cache hits (`llm`), tool and script execution (`tool`, `codemode`, `read`), transient API retries (`retry`), compactions (`compaction`), contract failures (`compaction-violation`), and fallback trims (`bounded-fallback`). Third, `session/*.jsonl` is written by `pi-coding-agent`'s `SessionManager`, capturing every committed turn message alongside full message snapshots after each `remember` compaction.

Second, `summary.json` is written when `dslh` exits, aggregating run-wide counters for analysis scripts. Top-level fields report wall time, turn count, fuel used, `peakContextTokens` (the highest `input + cacheRead + cacheWrite` reported by the provider on any call), and total cost. Three nested objects track loop-specific behavior: `compactions` lists every `remember` compaction while `projections` counts `view` rewrites, and `contracts` tallies `no-shrink` and `thrash` violations, `boundedFallbacks`, and post-compaction window fractions (`postFractions`, `meanPostFraction`). When code mode is active, the `codemode` block records script counts, nested calls, and `outputToNestedRatio`.

```json
{
  "style": "claude-code",
  "bounded": 0.75,
  "window": 65536,
  "thinking": "max",
  "exit": "completed",
  "turns": 18,
  "fuelUsed": 41,
  "peakContextTokens": 58420,
  "compactionCount": 1,
  "projections": 0,
  "contracts": {
    "violations": { "no-shrink": 0, "thrash": 0 },
    "viewViolations": { "no-shrink": 0, "thrash": 0 },
    "boundedFallbacks": 0,
    "boundedExceeded": 0,
    "postFractions": [0.312],
    "meanPostFraction": 0.312
  }
}
```

## Running FrontierHarness Eval in Docker with Harbor

The `harbor/` directory integrates `dslh` with [Harbor](https://pypi.org/project/harbor/) (`harbor/dslh_agent.py`) to evaluate styles on [FrontierHarness Eval](https://frontierharness.org) (`frontier-harness-eval/frontier-harness-eval@v1.1.0`) in local Docker containers. When a trial container starts, the adapter checks `uname -m` and uploads the matching `dist/dslh-linux-x64` or `dist/dslh-linux-arm64` binary to `/usr/local/bin/dslh`, so task images need no Node or Bun runtime. It then writes the task prompt to `/tmp/dslh-harbor/instruction.md`, passes `OLLAMA_API_KEY` and `OLLAMA_BASE_URL` through the exec environment, and syncs `/logs/agent/dslh` back to the host trial folder.

For quick checks, `harbor/run.sh` wraps reference verification (`oracle`), zero-API adapter tests (`stub`), single-task runs (`smoke`), and sequential sweeps (`grid`). When evaluating multiple styles together, `harbor/job_config.py` generates a single combined Harbor job JSON for `harbor run -c`. Sharing one job pool prevents slow trials on one style from leaving worker slots idle. The generator also sets `extra_allowed_hosts: ["ollama.com"]` so network-restricted tasks like `batched-eval-parity` can still reach the model endpoint.

```bash
# 1. Cross-compile Linux binaries and run one smoke trial in Docker
bun run build:linux
MODEL=deepseek-v4.1-flash:1017 STYLE=pi WINDOW=65536 harbor/run.sh smoke 'terminal-bench/regex-log'

# 2. Generate a shared-pool Harbor job config across styles and launch it
uv run --no-project harbor/job_config.py \
  --job-name exp-w64k \
  --model deepseek-v4.1-flash:1017 \
  --styles pi codex claude-code swe-agent gemini-cli plan-execute \
  --windows 65536 \
  --thinking max \
  --concurrency 6 > /tmp/exp-w64k.json

set -a; source .env; set +a
PYTHONPATH=harbor harbor run -c /tmp/exp-w64k.json -y
```

## Experiment plan and pilot v1 status

The planned benchmark study runs `deepseek-v4.1-flash:1017` with `thinking: max` across all 62 terminal-bench tasks in FrontierHarness Eval v1.1 (`frontier-harness-eval@v1.1.0`). Every style shares the exact same model, system prompt, and coding tools so only loop and compaction choices vary. Runs compare a tight `64K` (`65,536`-token) window that forces frequent context management against a `1M` (`1,048,576`-token) control window where compactions rarely fire, tracking pass rate, token cost, prompt-cache hit rate, and contract violations.

Before code mode and `bounded` landed, an initial shakedown (`pilot-v1`) was launched and then paused to finish those additions and tune concurrency. Across the two short tasks that finished grading during the shakedown (`log-summary-date-ranges` and `fix-git`), scored runs went `12/12`; both tasks stayed below `29K` peak context tokens, so destructive compactions never triggered on them and fired only on the much longer `batched-eval-parity` task before timeout or cancellation. Running two Harbor jobs simultaneously also hit an upstream rate limit: near 20 concurrent requests, Ollama returned HTTP `429` (`too many concurrent requests`), so subsequent runs cap concurrency at `<= 8`. No comparative conclusions across styles are claimed beyond those shakedown checks.
