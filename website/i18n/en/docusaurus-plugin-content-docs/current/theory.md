---
id: theory
title: "Theory: what the DSL guarantees and what it cannot"
sidebar_position: 6
---

Writing agent loops and context compaction in full TypeScript removes syntax limits on control flow while raising a direct question: what properties can the system formally guarantee, and what properties are impossible to decide ahead of time? Keeping that boundary sharp matters whenever you interpret benchmark failures or plan automated search over candidate agent programs. Each guarantee in `agent-loop-dsl` comes from a specific layer: host capability isolation, runtime mediation in `guard`, planned AST warnings, or single-step postcondition combinators in `src/steps/compaction/`.

## Why full TypeScript with capability isolation instead of a restricted AST

Early prototypes of this project used a restricted abstract syntax tree (AST, the tree structure a compiler parses source code into) mini-language where every loop carried a fixed iteration bound. That restricted language was dropped because it could not express the loop rewrites researchers actually want to test, such as best-of-n sampling, stateful verify-before-done checks, switching compaction styles mid-run, or delegating subtasks to sub-agents and folding their results. Adding a new AST node to a custom interpreter for every experiment turned the language itself into a bottleneck.

Safety in `agent-loop-dsl` comes from capabilities, leaving TypeScript syntax unrestricted. Even though a `Program` is written in Turing-complete TypeScript (meaning the language can express arbitrary general-purpose computation and unbounded loops), it touches the outside world solely through `run.io` (`llm`, `tool`, and `readFile`), and `guard()` wraps that interface on the host side to enforce budgets, record and replay traces, and emit events. Benchmark verifiers (such as Harbor test scripts) live outside `io` where no `Program` can reach them, and because `Program = (task, run) => Promise<Result>` is an ordinary function, passing `run` to sub-agents makes them share the parent's fuel budget and recording log automatically. As noted on the previous page, runtime self-modification is not implemented yet; its planned design keeps `tsc` checking, safe swap boundaries, and graders on the host side as well.

## Termination cannot be decided statically

Turing's halting problem (Turing, 1936) showed that no general algorithm can decide whether an arbitrary program halts. Rice's theorem (Rice, 1953) generalized that result: every non-trivial semantic property of programs in a Turing-complete language is undecidable, including whether a program halts, whether it calls `llm` at most `N` times, or whether it always compacts. Because `agent-loop-dsl` embeds inside full TypeScript, no static analyzer can decide termination across all valid agent programs without running them.

A sharper obstacle applies specifically to agents even on a five-line loop: whether `for (;;) { reply = think(); if (noToolCalls(reply)) return; ... }` halts depends on what the model outputs at runtime. Model the LLM as an external "oracle" (a black box that returns a syntactically valid reply on each query). Against an adversarial oracle that includes a tool call in every reply, that loop runs forever. Any sound static analysis looking at program text alone therefore has to answer "may not terminate". Termination is a joint property of `program x model x environment`, never of the program text by itself (likewise, λA's termination theorem assumes oracle calls return and bounds step count via `fix_n`, without guaranteeing task completion).

```ts
// Whether this minimal loop exits depends on io.llm outputs; program text alone cannot prove it halts
for (;;) {
  const reply = await ctx.io.llm({ system: ctx.system, messages, tools });
  if (toolCalls(reply).length === 0) break;
  const results = await runTools()(reply, ctx);
  messages = [...messages, reply, ...results];
}
```

Every classical route toward static termination proofs collapses into an explicit syntactic step bound once applied to an oracle-driven agent loop. Restricted total languages, such as the primitive-recursive LOOP language (Meyer & Ritchie, 1967), total functional programming (Turner, 2004), structural recursion in Agda or Coq, and λA's bounded fixpoint `fix_n`, achieve totality by moving fuel `n` into the syntax. Sound-but-incomplete termination provers, including ranking functions (Floyd, 1967), size-change termination (Lee, Jones & Ben-Amram, 2001), Terminator/T2 (Cook, Podelski & Rybalchenko, 2006), and AProVE, require a well-founded decreasing measure in program state. When the exit test reads an oracle reply, no such measure exists unless you add an explicit counter, so those provers answer "unknown" on realistic agent loops.

Automatic amortized resource analysis (such as RAML, Hoffmann et al.) similarly needs loop bounds determined by input structure. Faced with an oracle-driven loop, resource type systems cannot derive a finite bound either. Statically guaranteed termination and working until the task is done are incompatible: either the bound sits in syntax, or enforcement happens at runtime.

## From fixed fuel to a host policy layer (planned)

The current runtime (`src/core/run.ts`, used in `pilot-v1`) enforces termination with a simple `fuel` counter: every call through `guard` burns 1 unit of fuel (default `3000`) and throws `OutOfFuel` once exhausted. In practice, a flat call count has several drawbacks. Interactive users already have `Ctrl-C` (`AbortSignal`) and dislike hard cutoffs in the middle of a fix. At the same time, one `thinking: max` model call and one millisecond `ls` command cost the same 1 unit of fuel despite orders-of-magnitude differences in time and cost, and benchmark suites already impose per-task timeouts of their own.

Reframing the design around its architectural invariant resolves those mismatches: every external side effect passes through the host-controlled `guard`. What `guard` checks on each call can then become a host-chosen policy (a planned refactor from `fuel` to a general `Budget` policy; `src/core/run.ts` currently implements `fuel`). Interactive sessions can run with no hard cap by default or pause to ask the user when a threshold is hit, while benchmark runs match official task timeouts or dollar caps, leaving strict per-candidate hard stops for unattended program search and self-modification. Because every `io` call is appended to `IOLog`, pausing can act as a true checkpoint: save the log snapshot on pause, then resume later by replaying deterministically to the pause point before switching back to live calls.

## What static analysis can do: guardedness instead of termination

For people running agents, the useful property is controllability: the run stays observable, interruptible, and budgetable at all times. Drawing on productivity in coinduction (a mathematical framework for reasoning about systems that keep running while producing observable steps) and guarded recursion (Nakano, 2000), the right static condition is "guardedness," requiring every loop iteration and every recursive path to perform at least one `io` call instead of requiring the program to halt. As long as each iteration enters `guard` at least once, the host policy can inspect, budget, or cancel the run on every turn regardless of what the program does next.

Guardedness closes the single gap in pure capability isolation: a CPU-only spin loop such as `while (true) {}` makes zero `io` calls and therefore never enters `guard`. To close that gap, the planned defense (not yet in `src/`) pairs a sound-but-incomplete static check over the TypeScript AST with a runtime backstop. At load time, the checker warns if any loop body or recursion path lacks an `io` call, and it reports static cost-shape multipliers (such as `bestOfTwo` doubling `llm` calls per turn) or obvious unbounded self-recursion. At runtime, a Worker thread with a host watchdog timer catches any pure-CPU spin that slips past static warnings.

| Layer | Properties and mechanism | Status |
| :--- | :--- | :--- |
| Static analysis (AST) | Guardedness on loops and recursion, per-turn cost shape, obvious unbounded recursion (sound, incomplete, warnings only) | Planned (not yet in `src/`) |
| Runtime `guard` | Mediates every `llm`, `tool`, `script`, and `readFile` call; fuel limit, `AbortSignal`, deterministic record/replay, event tally | Implemented (`Budget` policy refactor planned) |
| Search / self-mod host | Strict per-candidate budgets, replay-based comparison, external benchmark verifier | Planned |

## Compaction contracts and the bounded combinator

Unlike termination, "this compaction made the context smaller" is a single-step postcondition that costs nothing to check right after a rewrite finishes. Without explicit checks, only the emergency overflow branch in `src/loop.ts` enforces shrinkage (exiting with `context_overflow` if tokens do not drop), while ordinary `remember` compactions in faithful product styles can fail to shrink or even grow the context. Unit tests in `test/contracts.test.ts` and empirical runs reproduce concrete counterexamples: `pi` cannot shrink when the newest turn alone exceeds `keepRecent` and a summary is prepended on top, and at small windows `claude-code` re-reading up to 5 files of 20,000 characters each can make the output larger than the input. A compaction that trims only slightly stays above the trigger minus a safety margin and fires again on the very next turn ("thrash"), while any uncapped LLM summary can produce arbitrarily long text.

By Rice's theorem, proving shrinkage statically for an arbitrary TypeScript `Rewrite` is undecidable. Individual built-in operators do admit simple bounds: `mask` is monotone non-increasing whenever the placeholder is shorter than the replaced text, `truncate` satisfies `|out| <= task + note + target * window`, and an LLM summary with `maxTokens` (supported on `summarize` and `askInContext` in `src/lib/compaction.ts`) satisfies `|out| <= kept + maxTokens + wrapper`. Because edge-case failures in faithful styles are experimental findings worth measuring, `defineCompaction` checks two contracts after every active compaction and emits `compaction-violation` events without altering the output: `"no-shrink"` when `after >= before`, and `"thrash"` when `after >= trigger - 0.05 * window` (`THRASH_MARGIN = 0.05`). Violation counts and post-compaction window fractions (`meanPostFraction`) are reported under `contracts` in `summary.json`.

When a run or a candidate rewrite needs an actual size guarantee, `src/steps/compaction/bounded.ts` provides the opt-in library combinator `bounded(r, { limit, fallback })` (also available from the CLI via `--bounded <limit>`). It runs `r` first; whenever `r` triggers compaction (changing messages, firing an inner `defineCompaction` even if it found no cut point or failed, throwing a non-fatal error, or handling `ctx.overflow`) and `size(out) = messageTokens(out) + overhead(input)` (counting the system-prompt and tool-schema overhead from the last reply's usage) exceeds `limit` (a window fraction when `<= 1`, or tokens when `> 1`), it replaces the output with `keepNewest` budgeted to `limit - overhead` and emits a `bounded-fallback` event. `keepNewest` pins the first user task message plus a one-line marker and picks the longest suffix of remaining messages starting at a non-`toolResult` boundary whose `tokens(...)` stays within `limit` (if even the newest turn alone is too large, it binary-searches a character cap on that turn's tool outputs so the turn still fits).

```ts
// Wrap any compaction step with bounded(), or pass --bounded 0.7 on the CLI
import { agent, bounded, claudeCodeCompact } from "./dsl";

export default agent({
  remember: bounded(claudeCodeCompact({ maxFiles: 5 }), { limit: 0.7 }),
});
```

That construction yields a clean single-step proposition: let `pinned` be the run's task message (`ctx.task`, or the first user message), `note` be the fallback's one-line marker, and `size(m) = messageTokens(m) + overhead(input)`. If `size([...pinned, note]) <= limit`, then for any `Rewrite` `r` (including uncapped LLM summaries, throwing or non-shrinking steps, or adversarial functions), every triggered compaction through `bounded(r, { limit })` returns messages with `size(out) <= limit`. Either `r`'s own output already satisfies `size(out) <= limit` and is returned directly, or `keepNewest` returns `[...pinned, note]` (within `limit` by assumption) or a suffix candidate that explicitly passed `tokens(candidate) <= limit - overhead`.

Four scope conditions qualify this proposition. First, `bounded` never fires on turns where `r` leaves messages unchanged and `ctx.overflow` is unset. Second, sizes are measured by `pi`'s local `tokens()` estimator, which can differ slightly from a remote provider's private tokenizer. Third, if the pinned task message plus marker already exceeds `limit`, the bound cannot hold physically, so the fallback keeps `[...pinned, note]` and sets `exceeded: true` on the event; fourth, bounding token count says nothing about whether the kept text preserves enough detail to solve the task.

## Summary of what is and is not guaranteed

Putting capability mediation, runtime fuel, and compaction contracts side by side clarifies what `agent-loop-dsl` guarantees and what remains outside formal guarantees. Recording contract violations separately from task scores lets experiments separate failures caused by lossy summary content from failures where compaction failed to shrink or thrashed. Passing `--bounded` also turns "faithful versus bounded compaction" into a clean experimental factor across all built-in styles.

| Area | Guaranteed | Not guaranteed |
| :--- | :--- | :--- |
| Side effects and grading | Every `llm`, `tool`, `script`, and `readFile` call goes through host `guard`; programs cannot reach external verifiers | What shell commands modify inside `--cwd` (isolated by container sandboxing instead) |
| Reproducibility | Given the same `IOLog`, replay produces identical responses and event stats up to the first diverged request | Identical outputs from live model APIs across separate network runs |
| Termination and control | Every `io` call is bounded by runtime `guard` fuel and `AbortSignal`; with planned guardedness, every iteration is interruptible | Static termination proofs (undecidable); finishing the coding task before fuel runs out |
| Context size | With `bounded(r, { limit })` and pinned task `<= limit`, every triggered compaction satisfies `tokens(out) <= limit`; default mode logs all `no-shrink` and `thrash` violations | Context growth on turns where `r` does not fire; exact match with a provider's remote tokenizer; summary quality or task success |
