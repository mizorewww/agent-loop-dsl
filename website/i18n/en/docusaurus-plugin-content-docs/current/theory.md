---
id: theory
slug: /theory
title: Theory
description: What agent-loop-dsl guarantees, what static analysis cannot decide, and how runtime contracts bound context compaction.
---

`agent-loop-dsl` embeds agent loops in full TypeScript, enforces capability boundaries at runtime through `guard()`, and expresses context-size guarantees as composable library combinators such as `bounded()`:

```ts
import { agent, bounded, codexCompact } from "./src/dsl";

// Whenever codexCompact fires, if messageTokens([task, note]) + overhead <= 0.6 * window,
// then messageTokens(out) + overhead <= 0.6 * window.
export default agent({
  remember: bounded(codexCompact({ threshold: 0.9 }), { limit: 0.6 }),
});
```

## Capabilities Instead of Restricted Syntax

Early prototypes of this project used a restricted AST language with syntactically bounded loops. That design was rejected because realistic loop modifications could not be expressed cleanly: spawning sub-agents, sampling best-of-`n` `think` candidates, holding closure state in `stop` to force a test run before finishing, or switching styles mid-task.

Safety in `agent-loop-dsl` comes from **capabilities**, while expressiveness comes from full TypeScript:

- A `Program` touches the outside world exclusively through `run.io` (`llm`, `tool`, `readFile`, `script`).
- `guard()` wraps `io` on the host side to enforce fuel limits, record `IOLog` entries, serve deterministic replays, and emit telemetry.
- Benchmark evaluators (such as Harbor's verifier) live outside `io`, so candidate programs cannot inspect or tamper with grading.
- Because `Program = (task, run) => Promise<Result>`, styles compose like ordinary async functions over the same `run.io` (see [Change the Loop](./changing-the-loop)).

**Planned (not yet implemented): runtime self-modification.** Allowing an agent to propose edits to its own `Program` is planned via a host capability `proposeProgram(source)` that runs `tsc` (returning diagnostics on failure), swaps programs only between tasks or turns, and evaluates candidates via counterfactual replay on recorded logs while keeping budgets and verifiers on the host.

## Termination Cannot Be Decided Statically

In a Turing-complete language like TypeScript, static analyzers cannot decide whether an arbitrary agent program halts, calls `io.llm` at most `N` times, or always compacts history (Turing, 1936; Rice, 1953).

For coding agents, a sharper obstacle applies even to the standard 5-line `while` loop:

```ts
for (let turn = 1; ; turn++) {
  const reply = await r.think(await r.view(messages, ctx), ctx);
  const results = await r.act(reply, ctx);
  if (r.stop({ reply, results, messages, turn })) return;
}
```

Whether `noToolCalls(reply)` ever holds depends on the outputs of an external language model. Modeling the LLM as an arbitrary oracle, an adversarial oracle that emits a tool call on every turn makes the loop run forever. Any **sound** static analyzer inspecting program text alone must therefore report "may not terminate." Termination is a property of `program × model × environment`, never of program syntax alone.

Every formal route to a static termination proof collapses into placing a syntactic step counter into the language:

- **Restricted total languages**: Primitive-recursive LOOP programs (Meyer & Ritchie, 1967), total functional programming (Turner, 2004), structural recursion in Coq or Agda, and λA's bounded fixpoint `fix_n` all guarantee termination by requiring a finite syntactic bound `n` (which moves runtime fuel into syntax and bounds step count without guaranteeing task completion).
- **Sound-but-incomplete termination provers**: Ranking functions (Floyd, 1967), size-change termination (Lee, Jones, & Ben-Amram, 2001), and Terminator/T2 (Cook, Podelski, & Rybalchenko, 2006) require a well-founded decreasing measure over program state. Because an agent loop exits on an oracle output, no decreasing measure exists unless you add an explicit counter.
- **Amortized resource analysis**: Resource-aware type systems such as RAML (Hoffmann et al.) likewise require statically bounded loop iterations and give no finite bound for oracle-driven loops.

Consequently, "statically guaranteed to stop" and "work until the task is done" cannot hold simultaneously: either a step bound is written in syntax, or termination is governed by runtime policy.

## From `fuel` to a Host Policy Layer

At current HEAD, `guard()` bounds execution with **`fuel`** (default `3000`): every call to `llm`, `tool`, `readFile`, `script`, or a nested tool inside a script consumes 1 unit, throwing `OutOfFuel` (exit code `2`) and closing any active QuickJS sandbox when exhausted.

Call-count fuel is a blunt instrument: interactive users already have `Ctrl-C` (`AbortSignal`), benchmarks enforce per-task wall-clock timeouts, and charging 1 unit treats a long reasoning call identically to `ls`. The durable invariant is that **every external effect crosses `guard()`**.

**Planned evolution (not yet implemented)**: Replace raw `fuel` with a configurable `Budget` policy in `guard()` supporting token, USD cost, wall-time, and call limits. Interactive runs can run unbounded or pause-and-ask (resuming from the recorded `IOLog` checkpoint), benchmarks match official task timeouts, and only unattended search or self-modification enforces strict per-candidate hard stops.

## What Static Analysis Can Check: Guardedness

Instead of static termination, the useful static property for agent programs is **guardedness**: every loop iteration and recursive path performs at least one `io` call, inspired by productivity in coinduction and guarded recursion (Nakano, 2000).

Guardedness closes the single bypass in capability gating: a pure spin loop `while (true) {}` makes zero `io` calls and never enters `guard()`.

| Mechanism | Status | What it checks or enforces |
| :--- | :--- | :--- |
| **Host `guard()`** | Implemented | Fuel cap (`OutOfFuel`), `AbortSignal`, deterministic `IOLog` record/replay, typed events. |
| **AST guardedness & cost-shape lint** | Planned | Sound, incomplete static warnings when a loop/recursion path lacks an `io` call, or when a role multiplies calls per turn (such as `bestOfTwo`). |
| **Worker watchdog** | Planned | Host-side wall-clock termination backstop for unguarded synchronous loops. |

## Compaction Contracts and `bounded()`

In `src/loop.ts`, only the overflow-recovery path enforces shrinkage (`messageTokens(compacted) < messageTokens(messages)` and at most 2 consecutive overflows, returning `reason: "context_overflow"` otherwise). On ordinary `remember` turns, faithful built-in styles are never blocked when they fail to shrink, because those failures are empirical behaviors worth measuring:

- **`pi`**: When the newest single turn exceeds `keepRecent`, `findCutPoint` can leave the context nearly unchanged (in a real 16K run, `pi` compacted `12.7K -> 11.9K` tokens against a `12.3K` trigger, thrashing on the next turn).
- **`claude-code`**: Re-reading up to 5 files × `20_000` characters via `io.readFile` can exceed the pre-compaction size on small context windows.
- **`swe-agent`**: Because `maskObservations({ keepLast: 5 })` keeps 5 full outputs unmasked, 5 large outputs alone can exceed a tight window (`107K` tokens at a `64K` window in `pilot-v2`, motivating [`swe-agent-bounded`](./styles#swe-agent-bounded)).
- **Uncapped LLM summaries**: Any summarization step without `maxTokens` can emit a long response.

Unlike termination, "compaction shrank the context" is a single-step postcondition checkable at runtime in `O(msgs.length)` time. `defineCompaction` checks two contracts whenever a compaction fires and emits `compaction-violation` events without altering the result:

1. **`no-shrink`**: `messageTokens(after) >= messageTokens(before)`.
2. **`thrash`**: `messageTokens(after) + overhead(before) >= trigger - δ`, where `δ = margin * window` (default `5%` of `window`), checked for steps with a token `trigger`.

Individual deterministic operators also satisfy structural bounds: `mask` is monotone non-increasing whenever its placeholder is shorter than the replaced tool output; `truncate` outputs at most `task + note + target * window`; and `summarize` / `askInContext` with `{ maxTokens }` cap visible summary text at `maxTokens` tokens.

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

| Property | Guaranteed? | How |
| :--- | :--- | :--- |
| **Capability isolation of side effects** | Yes | All model, tool, file-read, and script calls pass through `guard()`. |
| **Deterministic prefix replay** | Yes | `IOLog` request matching + `stampAfter` timestamps + atomic `io.script` replay. |
| **Post-compaction size ceiling** | Yes (opt-in) | `bounded(r, { limit })` when `messageTokens([task, note]) + overhead <= limit`. |
| **Contract violation visibility** | Yes | `defineCompaction` emits `compaction-violation` (`no-shrink`, `thrash`) on every firing. |
| **Static termination of arbitrary loops** | No | Undecidable / oracle-dependent; bounded at runtime by `fuel`, `AbortSignal`, and timeouts. |
| **Summary quality or task success** | No | Measured empirically on benchmarks (see [Experiments](./running-and-experiments)). |
