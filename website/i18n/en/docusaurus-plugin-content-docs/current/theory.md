---
id: theory
title: "Theory: what the DSL guarantees and what it cannot"
sidebar_position: 6
---

Writing agent loops and context compaction in full TypeScript removes custom syntax restrictions on control flow. At the same time, we need to state which properties the system guarantees and which properties cannot be decided statically before a run. Keeping that line clear helps attribute benchmark failures accurately and avoids overclaiming what static checks can prove during program search. This page covers capability isolation, undecidability of termination, runtime policies, and compaction contracts, noting what is in `src/` today and what is planned.

## Why full TypeScript with capability isolation instead of a restricted AST

Early prototypes of this project used a restricted abstract syntax tree (AST, the tree structure a compiler parses source code into) mini-language with fixed loop bounds. That approach was dropped because it could not naturally express best-of-n sampling, verify-before-done state, mid-run style switches, or sub-agent delegation. Extending a custom interpreter with new syntax nodes for each experiment slowed research down.

Safety in `agent-loop-dsl` comes from capabilities handed in by the host, leaving TypeScript syntax unrestricted. Although a `Program` is written in Turing-complete TypeScript (able to express arbitrary computation and unbounded loops), it touches the outside world solely through `run.io` (`llm`, `tool`, and `readFile`). On the host side, `guard()` wraps `io` to enforce budgets, record and replay logs, and emit events. Benchmark graders such as Harbor test scripts run outside `io`, where no `Program` can reach them.

Because `Program` is an async function taking `task` and `run`, all eight built-in styles compose like ordinary functions. Passing the outer `run` handle to sub-agents makes every nested call share the same budget and the same `IOLog` automatically. All four levels of loop changes on the previous page (tuning parameters, replacing one role, keeping cross-turn state, and running multi-stage programs via `dslh --program`) build on that function type.

Runtime self-modification, where an agent rewrites its own `Program` mid-run, is not implemented yet. The planned host capability `proposeProgram(source)` will check candidate code with `tsc` first and return compiler errors as `err` values for the agent to fix. Validated programs will swap in at safe boundaries between tasks, or between turns via an outer `Program`. Candidate rewrites can then be compared by replaying recorded logs while the grader and budget stay on the host side.

## Termination cannot be decided statically

In computability theory, the halting problem (Turing, 1936) proved that no general algorithm can decide whether every program halts. Rice's theorem (Rice, 1953) generalized that limit: every non-trivial semantic property of programs in a Turing-complete language is undecidable. Properties such as "always halts", "calls `llm` at most `N` times", or "always compacts" cannot be decided statically across all valid TypeScript programs.

A more direct obstacle applies to agents even on a five-line loop: when the loop exits depends on what the language model returns at runtime. Model the LLM as an external "oracle" (a black box returning a valid reply on each call). In `for (;;) { reply = think(); if (noToolCalls(reply)) return; ... }`, an adversarial oracle that includes a tool call in every reply makes the loop run forever.

Any sound static analyzer (one that never mislabels an infinite loop as safe) inspecting program text alone must therefore answer "may not terminate". Termination is a joint property of `program x model x environment`, never a property of program text alone. Likewise, λA's termination theorem assumes oracle calls return and guarantees finitely many steps, without guaranteeing task completion.

```ts
// Whether this loop exits depends on io.llm outputs; source code alone cannot prove it halts
for (;;) {
  const reply = await ctx.io.llm({ system: ctx.system, messages, tools });
  if (toolCalls(reply).length === 0) break;
  const results = await runTools()(reply, ctx);
  messages = [...messages, reply, ...results];
}
```

Every classical route toward static termination proofs collapses into an explicit syntactic step bound when applied to oracle-driven loops. The first route uses restricted total languages, including the primitive-recursive LOOP language (Meyer & Ritchie, 1967), total functional programming (Turner, 2004), and structural recursion in Agda or Coq. λA's bounded fixpoint operator `fix_n` belongs here too, where `n` is fuel moved into syntax.

The second route uses sound-but-incomplete termination provers, such as ranking functions (Floyd, 1967) and size-change termination (Lee, Jones & Ben-Amram, 2001). Modern automated tools include Terminator/T2 (Cook, Podelski & Rybalchenko, 2006) and AProVE. These provers need a well-founded decreasing measure in program state, and an oracle-driven exit test has none without an explicit counter, so they return "unknown".

The third route is automatic amortized resource analysis (such as RAML, Hoffmann et al.), which also requires loop bounds determined by input structure. Against an oracle-driven loop, resource type systems cannot derive a finite bound either. Statically guaranteed termination and running until the task is done are incompatible: either the step bound sits in syntax, or enforcement happens at runtime.

## From fixed fuel to a host policy layer (planned)

Current `src/core/run.ts` (used in `pilot-v1`) enforces runtime termination with a flat `fuel` counter: each call through `guard` deducts 1 unit of fuel (default `3000`) and throws `OutOfFuel` when exhausted. That flat call count has four practical drawbacks. First, interactive users already have `Ctrl-C` (`AbortSignal`) and dislike hard cutoffs mid-task. Second, a `thinking: max` model call and a millisecond `ls` command cost the same 1 unit of fuel despite wide differences in time and cost. Third, benchmarks already impose per-task timeouts, and fourth, guaranteed termination from an arbitrary step cap has limited value on its own.

The underlying architectural invariant is that every external side effect passes through the host-controlled `guard`. What `guard` enforces on each call can become a host-chosen policy (a planned refactor from `fuel` to a general `Budget` policy). Interactive sessions can default to no hard cap or pause and ask the user at a threshold. Benchmark runs can match official task timeouts or dollar caps, while unattended search and self-modification apply strict per-candidate hard stops. Because every call is recorded in `IOLog`, pause can act as a real checkpoint: save the log snapshot on pause, then replay to that point before resuming live calls.

## What static analysis can do: guardedness instead of termination

For users running agents, the useful property is controllability: keeping every run observable, interruptible, and budgetable. Drawing on productivity in coinduction (reasoning about ongoing systems that keep producing observable steps) and guarded recursion (Nakano, 2000), static checks can target "guardedness". Guardedness does not require halting, only that every loop iteration and recursive path perform at least one `io` call. Once every iteration enters `guard`, the host policy can intervene on every turn.

```ts
// Unguarded: pure CPU spin makes no io calls, so host guard never runs
while (!done) {
  attempts++;
}

// Guarded: each iteration makes at least one io call, so guard can intervene every turn
while (!done) {
  const reply = await ctx.io.llm({ system: ctx.system, messages, tools });
  done = toolCalls(reply).length === 0;
}
```

Guardedness closes the one hole left by capability isolation: a pure-CPU spin loop like `while (true) {}` with no `io` calls never enters `guard`. The planned defense (not yet in `src/`) pairs static AST warnings with a runtime backstop. At load time, the checker scans the TypeScript AST and warns if any loop body or recursion path lacks an `io` call. It also warns on cost multipliers (such as `bestOfTwo` doubling `llm` calls or `planAndDelegate` running up to 3 sub-agents times their turns) and obvious unbounded self-recursion. At runtime, running `Program` in a Worker thread with a watchdog timer catches any pure-CPU spin that slips past static warnings.

| Layer | Properties and mechanism | Status |
| :--- | :--- | :--- |
| Static analysis (AST) | Guardedness on loops and recursion, cost-shape warnings, obvious unbounded recursion (sound, incomplete, warnings only) | Planned (not yet in `src/`) |
| Runtime `guard` | Mediates every `llm`, `tool`, `script`, and `readFile` call; fuel cap, `AbortSignal`, record/replay, event tally | Implemented (`Budget` policy refactor planned) |
| Search / self-mod host | Strict per-candidate budgets, replay-based comparison, external benchmark verifier | Planned |

## Compaction contracts and the bounded combinator

Unlike termination, "this compaction made the context smaller" is a single-step postcondition checkable right after a rewrite finishes. In `src/loop.ts`, only the emergency context-overflow branch requires shrinkage, while normal `remember` calls do not block non-shrinking outputs. Unit tests (`test/contracts.test.ts`) and empirical traces document four concrete counterexamples.

First, when the newest turn exceeds `keepRecent`, `pi` removes very little and can even grow the context. One real run went only from `12.5k` to `11.7k`, still close to the trigger. Second, at small windows `claude-code` re-reading up to 5 files of 20,000 characters each can exceed input size. Third, compactions staying near the trigger cause near-every-turn re-compaction ("thrash"), and fourth, uncapped LLM summaries can emit long text.

By Rice's theorem, proving shrinkage statically for an arbitrary `Rewrite` is undecidable, though individual operators have direct bounds. `mask` is monotone non-increasing when the placeholder is shorter than the replaced text, and `truncate` satisfies `|out| <= task + note + target * window`. Likewise, `summarize` and `askInContext` with `maxTokens` satisfy `|out| <= kept + maxTokens + wrapper`.

Because edge cases in faithful styles are findings to report, `defineCompaction` checks two contracts whenever a compaction triggers (including when `rewrite` returns `msgs` unchanged) without blocking execution. It emits `"no-shrink"` when message-only estimates satisfy `messageTokens(after) >= messageTokens(before)`. When a token trigger is set, it emits `"thrash"` if `messageTokens(after) + overhead(before) >= trigger - 0.05 * window`. Violation counts and post-compaction window fractions are recorded under `contracts` in `summary.json`.

When a run needs an enforced size bound, `src/steps/compaction/bounded.ts` provides the library combinator `bounded(r, { limit, fallback })` (CLI `--bounded <limit>`). It runs `r` first and checks whether `r` compacted on this turn. Compaction counts as triggered when an inner `defineCompaction` fired, `r` threw a non-fatal error, `ctx.overflow` is set, or a raw function without `defineCompaction` changed messages.

Once triggered, `bounded` computes `size(out) = messageTokens(out) + overhead(input)`. If `size(out)` exceeds `limit` (`<= 1` window fraction, `> 1` tokens), it runs `keepNewest` on `r`'s original input under budget `limit - overhead` and emits `bounded-fallback`. `keepNewest` pins the task message plus a one-line marker and keeps the longest recent suffix of real turns from the input. If even the newest turn alone exceeds the budget, it binary-searches a character cap on that turn's tool outputs.

```ts
// Wrap any compaction step with bounded(), or pass --bounded 0.7 on the CLI
import { agent, bounded, claudeCodeCompact } from "./dsl";

export default agent({
  remember: bounded(claudeCodeCompact({ maxFiles: 5 }), { limit: 0.7 }),
});
```

This construction yields a single-step proposition: let `pinned` be the task message (`ctx.task`, or the first user message), `note` be the marker, and `size(m) = messageTokens(m) + overhead(input)`. If `size([...pinned, note]) <= limit`, then for any `Rewrite` `r` (including uncapped summaries, throwing steps, or adversarial functions), every triggered compaction through `bounded(r, { limit })` satisfies `size(out) <= limit`. Either `r`'s own output already satisfies `size(out) <= limit` and is returned as is. Otherwise `keepNewest` runs and returns `[...pinned, note]` (within `limit` by assumption) or a suffix candidate that passed `tokens(candidate) <= limit - overhead`.

Four conditions scope this proposition. First, `bounded` stays inactive on turns where `r` did not compact and `ctx.overflow` is unset (so chained non-compaction steps like `reflectOnErrors` do not trigger the fallback). Second, sizes use `pi`'s local estimator, which can differ slightly from a remote provider's tokenizer. Third, if the pinned task plus marker exceeds `limit`, `keepNewest` returns `[...pinned, note]` and sets `exceeded: true`. Fourth, bounding token count does not guarantee summary quality.

These compaction contracts serve three research needs. First, they separate failures caused by lossy summaries from failures caused by non-shrinking or thrashing compactions. Second, they state a provable single-step guarantee in plain library code. Third, they guard future self-modification runs where an agent-written rewrite might fail to shrink context at all.

## Summary of what is and is not guaranteed

Combining capability isolation, runtime mediation, and compaction contracts defines the exact scope of what `agent-loop-dsl` guarantees. Analysis scripts report contract violations alongside task rewards so failures from dropped facts can be separated from overflows or thrashing. Passing `--bounded` also lets experiments compare faithful product compaction directly against bounded compaction.

| Area | Guaranteed | Not guaranteed |
| :--- | :--- | :--- |
| Side effects and grading | Every `llm`, `tool`, `script`, and `readFile` call goes through host `guard`; programs cannot reach external verifiers | Which files shell commands edit inside `--cwd` (isolated by container sandboxing) |
| Reproducibility | Given the same `IOLog`, replay returns identical responses and event counts up to the first diverged request | Identical outputs from live model APIs across separate network runs |
| Termination and control | Every `io` call is bounded by runtime `guard` fuel and `AbortSignal`; with planned guardedness, every iteration is interruptible | Static termination proofs (undecidable); solving the coding task before fuel runs out |
| Context size | With `bounded(r, { limit })` and pinned task `<= limit`, every triggered compaction satisfies `size(out) <= limit`; default mode logs all `no-shrink` and `thrash` violations | Context growth on turns where `r` does not trigger; exact match with remote tokenizers; summary quality or task success |
