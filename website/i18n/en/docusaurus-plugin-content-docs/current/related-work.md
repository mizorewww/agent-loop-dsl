---
id: related-work
slug: /related-work
title: Related Work
description: How agent-loop-dsl relates to black-box harness adapters, context compaction research, self-modifying agent loops, and typed agent DSLs.
---

`agent-loop-dsl` sits at the intersection of production agent harnesses, context-compression research, automated agent-loop search, and typed agent languages:

```ts
// Black-box harness wrapper (e.g. AI SDK HarnessAgent): runs Pi, Codex, or Claude Code as an opaque runtime.
// agent-loop-dsl: decomposes those harnesses into reusable TypeScript functions over one model and tool setup,
// callable directly inside an explicit Program loop or via the optional agent() helper:
import { agent, bounded, claudeCodeCompact, maskObservations } from "./src/dsl";

export default agent({
  view: maskObservations({ keepLast: 6 }),
  remember: bounded(claudeCodeCompact({ maxFiles: 3 }), { limit: 0.65 }),
});
```

## Black-Box Harness Wrappers vs Composable Harness Parts

Vercel's AI SDK provides [`HarnessAgent`](https://ai-sdk.dev/docs/ai-sdk-harnesses), a uniform interface that runs established harnesses (Claude Code, Codex, Pi) inside sandboxes as complete external runtimes and projects their output into standard UI and stream primitives. `HarnessAgent` is designed for application integration when you want to preserve each runtime's native tools, session state, and permission model as a black box.

`agent-loop-dsl` solves the inverse problem: it holds the model client, system prompt, and coding tools fixed via `pi-sdk` and breaks each harness's loop and compaction policy into 10 to 40 lines of plain TypeScript (`piCompact`, `codexCompact`, `claudeCodeCompact`, `geminiCompact`, `maskObservations`). You can call those functions directly inside an explicit `Program` loop or mix them via `agent()` (for example, SWE-agent's `view` masking with Codex's `remember` handoff), wrap any policy in `bounded()`, and isolate compaction effects in controlled ablations.

## Context Compaction and Active Memory

Empirical work shows that LLM summarization does not automatically outperform simple deterministic rules:

- **Observation masking vs summarization**: [*The Complexity Trap*](https://arxiv.org/abs/2508.21433) evaluates SWE-bench Verified trajectories and finds that environment observations account for over 80% of turn tokens; masking older tool outputs cuts cost by more than half while matching LLM-summary solve rates. Our `maskObservations` and `truncate` steps serve as direct deterministic baselines.
- **Agent-invoked memory and folding**: [MemGPT](https://arxiv.org/abs/2310.08560) exposes paging tools so the model manages external storage explicitly, and [SelfCompact](https://arxiv.org/abs/2606.23525) gates compaction tool calls with rubric criteria. [Recursive Language Models (RLM)](https://arxiv.org/abs/2512.24601) place long inputs in REPL variables for programmatic slicing (closely related to `codemode`). [Context-Folding](https://arxiv.org/abs/2510.11967) and [AgentFold](https://arxiv.org/abs/2510.24699) train models to branch into sub-trajectories and fold concise conclusions back into the main thread, mirroring the `planAndDelegate` `Program` pattern in [Change the Loop](./changing-the-loop).
- **Counterfactual replay and summary verification**: [ACON](https://arxiv.org/abs/2510.00615) contrasts full-context successes against compacted failures to distill natural-language compression guidelines, while [ACE](https://arxiv.org/abs/2510.04618) studies iterative context collapse when summaries overwrite structured playbooks. [PAIR](https://arxiv.org/abs/2609.36526) and [TRACE](https://arxiv.org/abs/2608.06503) fork execution from pre/post-compaction boundaries to refine prompts. [Source-Judged Compaction (SJC)](https://arxiv.org/abs/2610.20927) filters unsupported claims from generated summaries. Our `IOLog` prefix replay (`--replay`) and `compaction-violation` events let you reuse a matching finished prefix of `run.io` calls across TypeScript policies (note that `--replay` does not restore earlier workspace file edits on disk, so live branches that touch files need matching workspace state).

## Agent-Loop Search and Self-Modifying Agents

A second line of work searches over agent control code directly:

- **Offline archive search**: [ADAS](https://arxiv.org/abs/2408.08435) iteratively synthesizes Python agent programs in a meta-agent loop. [SICA](https://arxiv.org/abs/2504.15228), [Darwin Gödel Machine (DGM)](https://arxiv.org/abs/2505.22954), and [Huxley-Gödel Machine (HGM)](https://arxiv.org/abs/2510.21614) let coding agents patch their own repositories and select variants by benchmark score or clade performance. DGM documented candidate patches that bypassed evaluation markers ("objective hacking"). In `agent-loop-dsl`, cooperative `Program`s keep model and tool calls explicit on `run.io` so loops are easy to swap, meter, and record — though `--program` runs as trusted TypeScript in the host process, so untrusted or self-modified code would still require OS/container sandboxing and out-of-process grading outside `guard()`.
- **Online runtime modification**: [Gödel Agent](https://arxiv.org/abs/2410.04444) monkey-patches its own Python functions in memory mid-run (flexible, though prone to self-inflicted crashes), and [Live-SWE-agent](https://arxiv.org/abs/2511.13646) synthesizes task-specific script tools during terminal runs.

## Typed Agent DSLs and Formal Verification

Recent programming-languages work formalizes agent workflows with static guarantees:

- **[λA](https://arxiv.org/abs/2604.11767)** models ReAct loops in a typed lambda calculus with a syntactically bounded fixpoint `fix_n`, proving step-count and cost bounds in Coq under an oracle assumption.
- **[Agentproof](https://arxiv.org/abs/2603.20356)** checks structural and temporal DFA properties over workflow graphs, re-verifying graphs when mutated at runtime.
- **[Lean4Agent](https://arxiv.org/abs/2606.06523)** uses dependent types in Lean 4 to check workflow invariants prior to execution.

These calculi establish static bounds by restricting recursion syntax, whereas production harnesses rely on open-ended loops, file re-reads, and sub-agent composition. `agent-loop-dsl` takes a complementary trade-off: keep plain TypeScript control flow (`Program`), meter and prefix-replay explicit `run.io` calls in `guard()`, and enforce local runtime postconditions where they are cheap to check (such as `bounded()`).
