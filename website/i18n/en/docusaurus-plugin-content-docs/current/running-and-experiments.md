---
id: running-and-experiments
title: Running, logs, and experiments
sidebar_position: 7
---

Alongside its TypeScript library exports, this repository includes CLI tools for single-task debugging, offline replay, and containerized benchmarks. You can run `dslh` on a local directory, inspect structured logs, or save external calls to a trace file for replay. For multi-task benchmarks, the adapter in `harbor/` uploads a standalone Linux binary into isolated Docker containers (lightweight virtualized Linux sandboxes) to execute each task.

## Building and running the dslh CLI

During local development after `bun install`, you can run `bun src/cli.ts` directly from source. For benchmark containers without Bun or Node.js installed, `bun run build` compiles a native executable and `bun run build:linux` cross-compiles `x64` and `arm64` Linux binaries. Two build details keep code mode working inside standalone binaries: `src/lib/sandbox.ts` embeds the QuickJS WebAssembly file, and `package.json` compiles `src/codemode-worker.ts` as a second entry point.

Model selection through `--model` accepts two formats. Passing `provider/id` looks up a model in `pi-ai`'s built-in catalog and reads that provider's API key from environment variables. Passing a bare model ID (or `ollama/<id>`) connects to an OpenAI-compatible endpoint configured by `--base-url`, `OLLAMA_BASE_URL`, or `OPENAI_BASE_URL`, reading `OLLAMA_API_KEY` or `OPENAI_API_KEY`. On reasoning models, `src/pi.ts` sets `thinkingLevelMap` so `--thinking xhigh` and `max` pass through verbatim instead of clamping to `high`.

```bash
# Build native and Linux standalone binaries
bun run build
bun run build:linux

# Run one task with bounded compaction enabled, recording external IO to trace.json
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

# Replay that run offline without network or shell calls unless a request diverges
bun src/cli.ts \
  --style claude-code \
  --instruction task.md \
  --window 65536 \
  --replay runs/claude-code-demo/trace.json
```

| Flag / exit code | Default | Description |
| :--- | :--- | :--- |
| `--style <name>` | One required | Built-in style: `pi`, `codex`, `claude-code`, `swe-agent`, `gemini-cli`, `plan-execute`, `pi-codemode`, `swe-agent-codemode` |
| `--program <file.ts>` | One required | Custom program path exporting `default: Program` or `program(dsl): Program` |
| `--instruction <file>` | Required | File holding the task prompt text |
| `--model <spec>` | `glm-5.3-flash` | Bare ID on the OpenAI-compatible Ollama endpoint, or `provider/id` in `pi-ai`'s catalog |
| `--window <N>` | `131072` | Context window in tokens measured by compaction triggers |
| `--fuel <N>` | `3000` | Maximum external `io` calls allowed before `OutOfFuel` |
| `--thinking <level>` | `max` | Reasoning effort (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) for every model call |
| `--tools <mode>` | Style default | Override tool exposure: `direct`, `codemode-on`, or `codemode-only` |
| `--bounded <limit>` | Disabled | Wrap `remember` in `bounded()` (`<= 1` window fraction, `> 1` tokens) |
| `--log <dir>` | Disabled | Output directory for `events.jsonl`, `summary.json`, and `session/` |
| `--cwd <dir>` | Current dir | Working directory for `bash`, `read`, `edit`, and `write` |
| `--base-url <URL>` | Env or Ollama | Override the base URL for OpenAI-compatible model endpoints |
| `--timeout-ms <N>` | Unset | Per-request HTTP timeout in milliseconds for model calls |
| `--record` / `--replay` | Disabled | Write `IOLog` to a JSON file, or replay deterministically from that file |
| Exit `0` / `2` / `130` / `1` | None | `0` finished (`completed` or `context_overflow`); `2` out of fuel; `130` interrupted; `1` error; `64` bad CLI usage |

## Log directory files and summary metrics

Passing `--log <dir>` writes three kinds of files into `<dir>`. First, `events.jsonl` uses JSONL format (one JSON object per line) stamped with elapsed milliseconds `t` to record events in order. Logged events cover startup settings, model usage, tool and script execution, network retries, compactions, contract violations, and fallback trims.

Second, `summary.json` is written on exit to aggregate run-wide counters. Top-level fields report duration, turns, fuel used, `peakContextTokens` (the highest `input + cacheRead + cacheWrite` on a single call), and cost. Inside it, `compactions` lists `remember` compactions (`view` masks increment `projections`), `contracts` counts violations, fallbacks, and post-compaction window fractions, and `codemode` tracks scripts and `outputToNestedRatio`. Third, `session/*.jsonl` is written by `SessionManager` with every committed message and each post-compaction context snapshot.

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
    "viewBoundedFallbacks": 0,
    "postFractions": [0.312],
    "meanPostFraction": 0.312
  }
}
```

## Running FrontierHarness Eval in Docker with Harbor

`harbor/dslh_agent.py` integrates `dslh` with [Harbor](https://pypi.org/project/harbor/) to run [FrontierHarness Eval](https://frontierharness.org) v1.1 inside local Docker containers. When a container starts, the adapter checks its CPU architecture and uploads the matching Linux binary from `dist/` to `/usr/local/bin/dslh`. Next, it writes the task prompt file, passes the model URL and API key through environment variables, and copies `/logs/agent/dslh` back to the host trial folder afterward.

For quick checks, `harbor/run.sh` provides reference-solution checks (`oracle`), adapter dry runs (`stub`), single-task checks (`smoke`), and sequential sweeps (`grid`). When evaluating multiple styles or windows, `harbor/job_config.py` builds one combined Harbor job JSON for `harbor run -c`, supporting `--tools` and `--bounded` factors. Sharing one job pool keeps slow tasks from leaving worker slots idle and adds `ollama.com` to allowed hosts on network-restricted tasks. Afterward, `analysis/summarize.py` aggregates rewards, costs, and contract violations across trial directories.

```bash
# 1. Cross-compile Linux binaries and run one single-task check in Docker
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

The planned benchmark study runs `deepseek-v4.1-flash:1017` with `thinking: max` across all 62 terminal coding tasks in FrontierHarness Eval v1.1. Every style uses the same system prompt and four coding tools so only loop and compaction rules vary. Runs compare a tight `64K` (`65,536`-token) window against a `1M` (`1,048,576`-token) control window where compactions rarely fire, tracking pass rate, cost, cache hit rate, and contract violations.

Before code mode and `bounded` landed, an initial trial run (`pilot-v1`) was started and paused to complete those features. On the two short tasks that finished grading during `pilot-v1` (`log-summary-date-ranges` and `fix-git`), scored runs went `12/12`. Both tasks stayed under `29K` peak context tokens without triggering `remember` compactions, whereas the longer `batched-eval-parity` task triggered compactions before timeout or cancellation. Running two jobs together hit HTTP `429` rate limits from Ollama near 20 concurrent requests. Later runs therefore cap concurrency at `8` or below, and no comparative claims across styles are drawn yet.
