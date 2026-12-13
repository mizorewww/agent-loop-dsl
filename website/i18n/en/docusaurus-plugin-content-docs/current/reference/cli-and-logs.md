---
id: cli-and-logs
slug: /reference/cli-and-logs
title: CLI, Events, and Logs
description: Reference for dslh CLI flags, exit codes, environment variables, events.jsonl entries, and summary.json fields.
---

`dslh` (`src/cli.ts`, compiled to `dist/dslh`) runs a built-in style or custom TypeScript `Program` on a single task instruction:

```bash
dslh --style <pi|codex|claude-code|swe-agent|gemini-cli|plan-execute|swe-agent-bounded|none|truncate|pi-codemode|swe-agent-codemode> | --program <file.ts>
     --instruction <file> --model <provider/id | endpoint model id> [--window <tokens>] [--fuel 3000]
     [--thinking off|minimal|low|medium|high|xhigh|max] [--tools direct|codemode-on|codemode-only]
     [--bounded <limit>] [--log <dir>] [--cwd <dir>] [--timeout-ms N]
     [--record <file>] [--replay <file>]
     endpoint model: [--base-url URL] [--context-window N] [--max-tokens N] [--reasoning on|off]
                     [--thinking-levels LIST] [--price-input X] [--price-cached-input X] [--price-output X]
```

## CLI Flags

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--style <name>` | required (or `--program`) | Built-in style name from `styles` (`pi`, `codex`, `claude-code`, `swe-agent`, `gemini-cli`, `plan-execute`, `swe-agent-bounded`, `none`, `truncate`, `pi-codemode`, `swe-agent-codemode`). |
| `--program <file.ts>` | required (or `--style`) | Path to a TypeScript module exporting `program(dsl): Program` (checked first) or `default: Program`. Loaded via dynamic `import()` as **trusted host code** (not sandboxed). |
| `--instruction <file>` | required | File containing the task prompt string. |
| `--model <spec>` | required | `<provider>/<id>` resolves from `pi-ai`'s built-in catalog; any other ID is a model on the OpenAI-compatible endpoint (see "Endpoint Model Configuration" below). |
| `--window <N>` | the model's context window | Target context window in tokens passed via `run.window` (used by compaction triggers and `bounded()`). |
| `--fuel <N>` | `3000` | Maximum metered `run.io` calls in `guard()` (`llm`, `tool`, `readFile`, `script`, and nested `tool` calls; `io.emit` is free) before throwing `OutOfFuel`. Does not stop pure JS loops or calls outside `run.io`. |
| `--thinking <level>` | `max` | Reasoning effort applied to all model calls: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`. |
| `--tools <mode>` | style's own (`direct`) | Passes `run.tools` (`direct`, `codemode-on`, or `codemode-only`). Applied automatically by `agent()`; custom `Program`s read `run.tools` if desired. |
| `--bounded <limit>` | unset | Passes `run.remember = (r) => bounded(r, { limit })`. Applied automatically by `agent()`; custom `Program`s read `run.remember` if desired. Positive number: `<= 1` is a fraction of `--window`, `> 1` is tokens. |
| `--log <dir>` | unset | Directory where `events.jsonl`, `summary.json`, and `session/*.jsonl` are written. |
| `--cwd <dir>` | `process.cwd()` | Working directory for `bash`, `read`, `edit`, and `write`. |
| `--timeout-ms <N>` | unset | Per-request HTTP timeout in milliseconds for model calls. |
| `--record <file>` | unset | Writes the run's `IOLog` JSON array to `<file>` in `finally` before exit. |
| `--replay <file>` | unset | Reads an `IOLog` JSON array and replays the matching finished prefix before switching permanently to live calls (does not reproduce earlier file side effects; not an isolation boundary). |
| `--help` | `false` | Prints usage text to `stderr` and exits with code `0`. |

## Endpoint Model Configuration

A `--model` that is not in `pi-ai`'s catalog becomes a model of an `openai-compatible` provider on an OpenAI-compatible (chat completions) endpoint. The endpoint cannot describe the model, so these fields come from a flag or, failing that, an env var. They match the fields of the same name on `pi-ai`'s `Model`. If a required setting is missing, `dslh` fails with an error that names the flag and the variable. `.env.example` at the repository root is a complete example.

| Flag | Env var | Default | Description |
| :--- | :--- | :--- | :--- |
| `--base-url <URL>` | `OPENAI_BASE_URL` | required | Endpoint URL. |
| `--context-window <N>` | `DSLH_MODEL_CONTEXT_WINDOW` | required | The model's real context window (`Model.contextWindow`); also the default `--window`. |
| `--max-tokens <N>` | `DSLH_MODEL_MAX_TOKENS` | required | Maximum output tokens (`Model.maxTokens`; shared by reasoning and the answer). |
| `--reasoning on\|off` | `DSLH_MODEL_REASONING` | `off` | Reasoning model; when `on`, `--thinking` is sent as `reasoning_effort`. |
| `--thinking-levels <list>` | `DSLH_MODEL_THINKING_LEVELS` | unset | `pi-ai`'s `thinkingLevelMap` as `level=value,…` (empty value = unsupported), e.g. `xhigh=xhigh,max=max`. |
| `--price-input <X>` | `DSLH_MODEL_PRICE_INPUT` | `0` | USD per 1M uncached input tokens. |
| `--price-cached-input <X>` | `DSLH_MODEL_PRICE_CACHED_INPUT` | `0` | USD per 1M cached input tokens (`Model.cost.cacheRead`). |
| `--price-output <X>` | `DSLH_MODEL_PRICE_OUTPUT` | `0` | USD per 1M output tokens. |

`reasoning_effort` is an OpenAI parameter, and its standard values run only from `minimal` to `high`. Without `--thinking-levels`, `pi-ai` clamps `xhigh` and `max` to `high`. An endpoint that accepts more levels must declare them.

## Environment Variables and Exit Codes

- **Authentication**: Endpoint models read `OPENAI_API_KEY`. Catalog `<provider>/<id>` models read that provider's standard API key environment variable in `pi-ai` (such as `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`).
- **Endpoint and model description**: See "Endpoint Model Configuration" above.

| Exit code | `summary.json` `exit` | Meaning |
| :--- | :--- | :--- |
| `0` | `"completed"` or `"context_overflow"` | `Program` returned a `Result` (e.g. `stop` returned `true`, or `loop()` overflow recovery gave up cleanly). |
| `1` | `"error"` | Uncaught error (including unknown `--style`, missing endpoint settings, or model/tool/program errors). |
| `2` | `"out_of_fuel"` | `OutOfFuel` escaped `Program` after `guard()` exhausted `--fuel`. |
| `64` | (not written) | Missing required flags or invalid `--thinking`/`--tools`/`--bounded` value. |
| `130` | `"aborted"` | Interrupted by `SIGINT` or `SIGTERM` and exited via abort error. |

## History, Model Input, Recorded IO, Stopping, and Stats

When reading logs or writing a custom `Program`, keep these five concepts separate:

- **History (`messages`)**: The conversation array your `Program` keeps in memory and returns in `Result.messages`. Each turn appends `reply` and tool results; only `remember` (or explicit reassignment in your code) rewrites it. `summary.json`'s `finalContextTokens` measures `tokens(result.messages)`.
- **Model input (`LLMRequest`)**: The `{ system, messages, tools, options }` sent to one `io.llm` call. In `loop()`, `view` builds a temporary `context` per turn without changing history; summarization helpers (`summarize`, `askInContext`, `piCompact`, `geminiCompact`) send their own separate `LLMRequest`s.
- **Recorded IO (`IOLog`)**: The flat list of `run.io` boundary calls written by `--record` (`llm`, `tool`, `read`, `script`, and nested `tool`). It does not record in-memory history rewrites, `io.emit` events, or disk side effects.
- **Stopping (`stop`)**: An explicit `Program` stops whenever it returns `{ messages, turns, reason }`. In `loop()` (used by `agent()`), each turn runs tools, appends `reply` + `results`, emits `turn`, and calls `stop({ reply, results, messages, turn })` (default `noToolCalls`: `toolCalls(reply).length === 0`); if `true`, `loop()` returns `"completed"` before running `remember`. On a real context-window overflow, `loop()` skips tools, runs `remember(..., { ...ctx, overflow: true })`, and returns `"context_overflow"` if consecutive overflows exceed 2 or `messageTokens` did not shrink.
- **Stats (`tally()` and `summary.json`)**:
  - `tally()` aggregates only events sent to `io.emit` (`guard()` emits `llm`, `tool`, `read`, and `script` automatically for both live and replayed calls).
  - `llmCalls`, `llmMs`, `cost`, `tokens`, and `peakContextTokens` cover **all** `io.llm` calls (main turns, `init`, and compaction summaries alike).
  - `toolCalls`, `toolErrors`, and `toolMs` cover **all** `io.tool` calls, **including** nested tool calls inside `codemode` scripts (which also increment `codemode.nestedCalls`). A `codemode` script wrapper itself emits `script` (counted in `codemode.scripts`), not `tool`.
  - `compactionCount`, `projections`, and `contracts` count only `compaction`, `compaction-violation`, and `bounded-fallback` events (emitted by `defineCompaction`/`bounded` or manually via `io.emit`). A custom `Program` that rewrites `messages` directly without emitting events leaves those counts at `0`, and `<log>/session/*.jsonl` only records turns/compactions that emit `turn`/`compaction`/`bounded-fallback` events.
  - `turns` and `finalContextTokens` come from the returned `Result` (not `tally()`), so they are `null` on error, abort, or fuel exhaustion; `fuelUsed` is `fuel - io.fuelLeft()` (excluding free `io.emit` calls).

---

## `events.jsonl` Schema

Every line in `<log>/events.jsonl` has `{ t: number, event: string, ... }`, where `t` is milliseconds since `dslh` started:

- **`"start"`**: `{ style, tools, bounded, model, window, fuel, thinking, cwd }`
- **`"llm"`**: `{ model, ms, stop, in, out, cacheRead, cacheWrite, cost, calls, replayed, error? }` (`error` truncated to 300 chars if present)
- **`"tool"`**: `{ name, ms, error, replayed, parent? }` (`parent` is the `codemode` `toolCall.id` for nested script calls)
- **`"codemode"`** (emitted from in-memory `Event` `type: "script"`): `{ id, error, outputChars, replayed }`
- **`"read"`**: `{ path, ok, replayed }`
- **`"retry"`**: `{ attempt, max, delayMs, error }` (scheduled HTTP retry from `retryAssistantCall`)
- **`"compaction"`**: `{ type: "compaction", name, phase, turn, before, after, next, window, msgsBefore, msgsAfter, error? }` (`messages` is stripped from `events.jsonl` and written instead to `session/*.jsonl` as a `"dslh.compaction"` custom entry when `phase === "remember"` and `!error`)
- **`"compaction-violation"`**: `{ type: "compaction-violation", name, phase, turn, kind: "no-shrink" | "thrash", before, after, overhead, trigger, margin, window }` (`before` and `after` are `messageTokens`; `trigger` is `null` when no token trigger is set)
- **`"bounded-fallback"`**: `{ name, phase, turn, before, after, overhead, limit, window, exceeded }` (`before` and `after` are `messageTokens + overhead`; full `messages` snapshot is written to `session/*.jsonl` when `phase === "remember"`)
- **`"error"`**: `{ error }` (logged when `dslh` catches a fatal exception)

Note: In-memory `io.emit` also emits `{ type: "turn", turn, reply, results }`, which `dslh` appends to `<log>/session/*.jsonl` instead of `events.jsonl`.

---

## `summary.json` Fields

Written to `<log>/summary.json` in `finally` before `dslh` exits:

- **Run metadata**: `style` (`string`), `tools` (`string | null`), `bounded` (`number | null`), `model` (`string`), `window` (`number`), `thinking` (`string`), `exit` (`"completed" | "context_overflow" | "out_of_fuel" | "aborted" | "error"`), `error?` (`string`), `durationMs` (`number`).
- **Loop & context counters**:
  - `turns` (`number | null`): Final turn count from `Result` (`null` on uncaught error/abort/fuel exhaustion).
  - `fuelUsed` (`number`): Total `io` fuel units consumed (`fuel - io.fuelLeft()`).
  - `finalContextTokens` (`number | null`): `tokens(result.messages)` at run end.
  - `peakContextTokens` (`number`): Largest `input + cacheRead + cacheWrite` reported across all `llm` calls.
- **Call, timing, cost, and token totals**:
  - `llmCalls`, `toolCalls`, `toolErrors`, `fileReads` (`number`) (`toolCalls` includes nested `codemode` tool calls, not the outer `script` call)
  - `llmMs`, `toolMs` (`number`): Sum of reported model and tool durations in milliseconds.
  - `cost` (`number`): Total USD cost computed by `pi-ai`'s `calculateCost` (endpoint models use the `DSLH_MODEL_PRICE_*` prices, `0` when unset; `analysis/summarize.py` can recompute with `--price-*` or the same env vars).
  - `tokens`: `{ input, output, cacheRead, cacheWrite, total }` summed across all `llm` calls.
- **Compaction and contract totals**:
  - `compactionCount` (`number`): Length of `compactions` (`remember` and `init` compactions; excludes `view`).
  - `compactions` (`Array`): Every non-`view` `compaction` event object (without `messages`).
  - `projections` (`number`): Count of `compaction` events emitted during `phase === "view"`.
  - `contracts`:
    - `violations`: `{ "no-shrink": number, thrash: number }` (`remember` / `init` phases)
    - `viewViolations`: `{ "no-shrink": number, thrash: number }` (`view` phase)
    - `boundedFallbacks` (`number`): `bounded-fallback` count outside `view`.
    - `boundedExceeded` (`number`): Count of non-`view` `bounded-fallback` events with `exceeded: true`.
    - `viewBoundedFallbacks` (`number`): `bounded-fallback` count in `view`.
    - `postFractions` (`number[]`): Post-compaction `next / window` (or `bounded`'s `after / window` if fallback ran on that turn) for each successful `remember` compaction.
    - `meanPostFraction` (`number | null`): Mean of `postFractions` rounded to 4 decimals (`null` if empty).
- **`codemode` totals**:
  - `scripts` (`number`), `scriptErrors` (`number`), `nestedCalls` (`number`), `outputChars` (`number`), `nestedResultChars` (`number`), and `outputToNestedRatio` (`number | null`, `outputChars / nestedResultChars` rounded to 4 decimals when `nestedResultChars > 0`).
