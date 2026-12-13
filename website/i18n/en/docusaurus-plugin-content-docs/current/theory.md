---
id: theory
slug: /theory
title: Theory
description: What agent-loop-dsl actually guarantees and does not guarantee, why static analysis cannot decide termination, and how bounded() caps compaction size.
---

`agent-loop-dsl` writes agent loops in plain TypeScript (`Program = (task, run) => Promise<Result>`). When a program sends model and tool calls through `run.io`, the host's `guard()` meters calls (`fuel`), records and prefix-replays `IOLog`, and emits events, while library combinators such as `bounded()` put a runtime size ceiling on individual compaction steps:

```ts
import { bounded, codexCompact, type Rewrite } from "./src/dsl";

// Whenever codexCompact fires, if messageTokens([...pinned, note]) + overhead <= 0.6 * window,
// then messageTokens(out) + overhead <= 0.6 * window.
const compact: Rewrite = bounded(codexCompact({ threshold: 0.9 }), { limit: 0.6 });
// Call `messages = await compact(messages, ctx)` directly in your own Program loop,
// or pass it to the optional `agent({ remember: compact })` helper.
```

## Explicit IO Instead of Restricted Syntax

Early prototypes of this project used a restricted AST language with syntactically bounded loops. That design was rejected because realistic loop modifications could not be expressed cleanly: spawning sub-agents, sampling best-of-`n` candidates, running a verification pass before finishing, or switching strategies mid-task.

`agent-loop-dsl` keeps full TypeScript and makes external calls explicit on `run.io`:

- **Explicit IO convention**: Built-in styles and helpers talk to the model and tools through `run.io` (`llm`, `tool`, `readFile`, `script`). A `Program` is just an async function `(task, run) => Promise<Result>`, so you can use ordinary variables, loops, and branches or call other `Program`s directly (see [Change the Loop](./changing-the-loop)). `agent(spec)` is an optional convenience helper for the common 5-step loop.
- **What `guard()` actually does**: Wraps `World` to meter `llm`, `tool`, `readFile`, and `script` (plus nested `tool` calls inside a script) with `fuel`, record `IOLog`, serve a matching finished prefix on replay, and emit typed events. Note that `io.emit` is **free** (0 fuel).
- **What `guard()` does NOT do (important limits)**:
  - **`--program` is trusted TypeScript, not a sandbox**: `dslh --program` dynamically `import()`s the file inside the host Bun process. Nothing in the runtime stops it from importing `node:fs`, calling `fetch` or `Bun.spawn`, or reading environment variables. (Only LLM-generated `codemode` JS runs inside QuickJS Wasm, and those scripts can still call whatever tools are exposed to them.)
  - **Not a termination guarantee**: `guard()` only deducts fuel when metered `run.io` methods are called. A pure JS loop (`while (true) {}`), a loop calling only `io.emit`, or code that catches `OutOfFuel` will not be stopped by `guard()`.
  - **Not benchmark security**: In Harbor runs, container lifecycle and post-run grading live in Harbor outside `dslh`, not from `guard()` confining untrusted TypeScript.

**Planned (not yet implemented): runtime self-modification.** Running untrusted or agent-generated candidate `Program`s would require real isolation outside the TypeScript runtime (OS/container/process sandboxing, out-of-process budget enforcement, and a separate verifier), not `guard()` alone.

## When does a loop stop?

A model may keep requesting tools. The condition `toolCalls(reply).length === 0` alone gives no upper bound on turns. A program can still have a provable bound, for example by processing a finite list once.

In the built-in loops, each pass calls `session.query`, which spends fuel. With finite fuel, if each call and the work between calls finish and `OutOfFuel` propagates, the loop eventually returns or throws. This says nothing about task success. A custom `while (true) {}` spends no fuel at all.

## From `fuel` to a Host Policy Layer

At current HEAD, `guard()` meters `run.io` calls with **`fuel`** (default `3000`): each call to `io.llm`, `io.tool`, `io.readFile`, `io.script`, or a nested `io.tool` inside a script consumes 1 unit, while `io.emit` consumes 0. Exhausting fuel throws `OutOfFuel` (CLI exit code `2`; built-in `defineCompaction`, `bounded`, and `codemode` rethrow it, and `codemode` closes its QuickJS instance). `SIGINT`/`SIGTERM` cancellation is wired separately by `dslh` via `run.signal` (`AbortSignal`) into `piWorld`, `codemode`, and helpers.

Call-count fuel is a blunt instrument: interactive users already have `Ctrl-C` (`AbortSignal`), benchmarks enforce per-task wall-clock timeouts, and charging 1 unit treats a long reasoning call identically to `ls`. For cooperative programs that keep external calls on `run.io`, routing through `guard()` lets budgeting evolve independently of the loop code.

**Planned evolution (not yet implemented)**: Replace raw `fuel` with a configurable `Budget` policy in `guard()` supporting token, USD cost, wall-time, and call limits. Interactive runs can run unbounded or pause-and-ask, benchmarks match official task timeouts, and unattended search or self-modification would pair hard budgets with external process/container isolation.

## What Static Analysis Can Check: Guardedness

Instead of static termination, a useful static check for cooperative agent programs is **guardedness**: every loop iteration and recursive path performs at least one metered `io` call, inspired by productivity in coinduction and guarded recursion (Nakano, 2000).

Even when a program follows the `run.io` convention and does not call host APIs directly, a pure spin loop (`while (true) {}`) or a loop calling only `io.emit` consumes zero fuel. Guardedness targets that gap:

| Mechanism | Status | What it checks or enforces |
| :--- | :--- | :--- |
| **Host `guard()`** | Implemented | Meters `io.llm`/`tool`/`readFile`/`script` with `fuel` (`OutOfFuel`; `emit` is free), records `IOLog`, replays matching finished prefix before going live, emits typed events. |
| **`dslh` `AbortSignal` forwarding** | Implemented | Binds `SIGINT`/`SIGTERM` to `run.signal` and forwards it to `piWorld` and `codemode` to cancel in-flight calls. |
| **AST guardedness & cost-shape lint** | Planned | Sound, incomplete static warnings when a loop/recursion path lacks a metered `io` call, or when a step multiplies calls per turn (such as `bestOfTwo`). |
| **Worker / out-of-process watchdog** | Planned | Wall-clock termination backstop for unguarded synchronous loops. |

## Compaction Contracts and `bounded()`

In `src/loop.ts`, only the overflow-recovery path enforces shrinkage (`messageTokens(compacted) < messageTokens(messages)` and at most 2 consecutive overflows, returning `reason: "context_overflow"` otherwise). On ordinary `remember` turns, faithful built-in styles are never blocked when they fail to shrink, because those failures are empirical behaviors worth measuring:

- **`pi`**: When the newest single turn exceeds `keepRecent`, `findCutPoint` can leave the context nearly unchanged (in a real 16K run, `pi` compacted `12.7K -> 11.9K` tokens against a `12.3K` trigger, thrashing on the next turn).
- **`claude-code`**: Re-reading up to 5 files × `20_000` characters via `io.readFile` can exceed the pre-compaction size on small context windows.
- **`swe-agent`**: Because `maskObservations({ keepLast: 5 })` keeps 5 full outputs unmasked, 5 large outputs alone can exceed a tight window (`107K` tokens at a `64K` window in `pilot-v2`, motivating [`swe-agent-bounded`](./styles#swe-agent-bounded)).
- **Uncapped LLM summaries**: Any summarization step without `maxTokens` can emit a long response.

Unlike termination, "compaction shrank the context" is a single-step postcondition checkable at runtime in `O(msgs.length)` time. `defineCompaction` checks two contracts whenever a compaction fires and emits `compaction-violation` events without altering the result:

1. **`no-shrink`**: `messageTokens(after) >= messageTokens(before)`.
2. **`thrash`**: `messageTokens(after) + overhead(before) >= trigger - δ`, where `δ = margin * window` (default `5%` of `window`), checked for steps with a token `trigger`.

Individual deterministic operators also have clear structural behavior: `mask` is monotone non-increasing whenever its placeholder is shorter than the replaced tool output; `truncate` keeps `[task, note]` plus the newest valid cut-point suffix targeting `target * window` (returning `msgs` unchanged if a single newest turn has no earlier cut point; wrap in `bounded()` for a hard cap); and `summarize` / `askInContext` with `{ maxTokens }` cap visible summary text at `maxTokens` estimated tokens.

### Proposition (`bounded`)

Let `pinned` be the run's task message (`ctx.task`, or the first user message), `note` be `keepNewest`'s one-line marker, and `overhead = overhead(input)` (the gap between provider-anchored `tokens(input)` and `messageTokens(input)`).

> **Proposition.** If `messageTokens([...pinned, note]) + overhead <= limit`, then for **any** `Rewrite` `r` (including LLM summaries, custom code, non-shrinking rewrites, or rewrites that throw non-fatal errors), on every turn where `r` compacts:
>
> `messageTokens(bounded(r, { limit })(msgs)) + overhead <= limit`

**Proof sketch**: `bounded()` returns `r`'s output only when `messageTokens(out) + overhead <= limit`. Otherwise it runs `keepNewest` on `r`'s input with budget `limit - overhead`. Because `note` is stamped after all messages (`stampAfter`), `tokens(candidate) === messageTokens(candidate)` (no earlier reply anchors usage), so every suffix tested by `keepNewest` (and by `newestTurnCut`) satisfies `messageTokens(fixed) <= limit - overhead`, falling back to `[...pinned, note]`, which fits by assumption.

**Scope limits**:

- Covers only turns where `r` compacted (`bounded()` never compacts on idle turns).
- Measured in `pi-ai`'s estimator (`messageTokens` + current-turn `overhead`), which may differ slightly from the provider's next-turn tokenizer count.
- Emits `exceeded: true` on `bounded-fallback` if `[...pinned, note]` itself exceeds `limit`, or if a user-supplied custom `Fallback` exceeds `limit - overhead`.
- Guarantees token size only, never summary fidelity or task completion.

## Summary of Guarantees

| Property | Guaranteed? | Notes |
| :--- | :--- | :--- |
| **Metering and event logging for `run.io` calls** | Yes (for calls via `run.io`) | `guard()` charges `fuel`, records `IOLog`, and emits events for `llm`, `tool`, `readFile`, `script` (and nested `tool` calls); `io.emit` is free. |
| **Matching-prefix IO replay** | Yes (matching finished prefix only) | Replays matching finished `IOLog` entries (ignoring `timestamp`) then switches to live; does not reproduce disk file edits or promise perfect determinism for arbitrary JS. |
| **Post-compaction size ceiling** | Yes (opt-in, `pi-ai` estimator) | `bounded(r, { limit })` when `messageTokens([...pinned, note]) + overhead <= limit`. |
| **Contract violation visibility** | Yes | `defineCompaction` emits `compaction-violation` (`no-shrink`, `thrash`) on every firing. |
| **Sandboxing arbitrary `--program` TypeScript** | No | `--program` runs as trusted code via dynamic `import()` in the host process; `guard()` does not prevent direct Node/Bun IO or provide benchmark security. |
| **Termination of arbitrary loops (static or runtime)** | No | Static termination is undecidable and model-dependent; `fuel` only meters `run.io` calls and does not stop pure JS loops (`while (true) {}`) or caught `OutOfFuel`. |
| **Summary quality or task success** | No | Measured empirically on benchmarks (see [Experiments](./running-and-experiments)). |
