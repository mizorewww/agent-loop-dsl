---
id: related-work
slug: /related-work
title: Related Work
description: How agent-loop-dsl relates to black-box harness adapters, context compaction research, self-modifying scaffolds, and typed agent DSLs.
---

`agent-loop-dsl` sits at the intersection of production agent harnesses, context-compression research, automated scaffold search, and typed agent languages:

```ts
// Black-box harness wrapper (e.g. AI SDK HarnessAgent): runs Pi, Codex, or Claude Code as an opaque runtime.
// agent-loop-dsl: decomposes those harnesses into interchangeable steps on one substrate:
import { agent, bounded, claudeCodeCompact, maskObservations } from "./src/dsl";

export default agent({
  view: maskObservations({ keepLast: 6 }),
  remember: bounded(claudeCodeCompact({ maxFiles: 3 }), { limit: 0.65 }),
});
```

## Black-Box Harness Wrappers vs Composable Harness Parts

Vercel's AI SDK provides [`HarnessAgent`](https://ai-sdk.dev/docs/ai-sdk-harnesses), a uniform interface that runs established harnesses (Claude Code, Codex, Pi) inside sandboxes as complete external runtimes and projects their output into standard UI and stream primitives. `HarnessAgent` is designed for application integration when you want to preserve each runtime's native tools, session state, and permission model as a black box.

`agent-loop-dsl` solves the inverse problem: it holds the model client, system prompt, and coding tools fixed via `pi-sdk` and decomposes each harness's control loop and compaction policy into 10 to 40 lines of TypeScript (`piCompact`, `codexCompact`, `claudeCodeCompact`, `geminiCompact`, `maskObservations`). That decomposition lets you mix parts across harnesses (for example, SWE-agent's `view` masking with Codex's `remember` handoff), wrap any policy in `bounded()`, and isolate compaction effects in controlled ablations.

## Context Compaction and Active Memory

Empirical work shows that LLM summarization does not automatically outperform simple deterministic rules:

- **Observation masking vs summarization**: [*The Complexity Trap*](https://arxiv.org/abs/2508.21433) evaluates SWE-bench Verified trajectories and finds that environment observations account for over 80% of turn tokens; masking older tool outputs cuts cost by more than half while matching LLM-summary solve rates. Our `maskObservations` and `truncate` steps serve as direct deterministic baselines.
- **Agent-invoked memory and folding**: [MemGPT](https://arxiv.org/abs/2310.08560) exposes paging tools so the model manages external storage explicitly, and [SelfCompact](https://arxiv.org/abs/2606.23525) gates compaction tool calls with rubric criteria. [Recursive Language Models (RLM)](https://arxiv.org/abs/2512.24601) place long inputs in REPL variables for programmatic slicing (closely related to `codemode`). [Context-Folding](https://arxiv.org/abs/2510.11967) and [AgentFold](https://arxiv.org/abs/2510.24699) train models to branch into sub-trajectories and fold concise conclusions back into the main thread, mirroring the `planAndDelegate` `Program` pattern in [Change the Loop](./changing-the-loop).
- **Counterfactual replay and summary verification**: [ACON](https://arxiv.org/abs/2510.00615) contrasts full-context successes against compacted failures to distill natural-language compression guidelines, while [ACE](https://arxiv.org/abs/2510.04618) studies iterative context collapse when summaries overwrite structured playbooks. [PAIR](https://arxiv.org/abs/2609.36526) and [TRACE](https://arxiv.org/abs/2608.06503) fork execution from pre/post-compaction boundaries to refine prompts. [Source-Judged Compaction (SJC)](https://arxiv.org/abs/2610.20927) filters unsupported claims from generated summaries. Our `IOLog` prefix replay (`--replay`) and `compaction-violation` events provide executable infrastructure for these counterfactual forks over TypeScript policies.

## Scaffold Search and Self-Modifying Agents

A second line of work searches over agent control code directly:

- **Offline archive search**: [ADAS](https://arxiv.org/abs/2408.08435) iteratively synthesizes Python agent scaffolds in a meta-agent loop. [SICA](https://arxiv.org/abs/2504.15228), [Darwin Gödel Machine (DGM)](https://arxiv.org/abs/2505.22954), and [Huxley-Gödel Machine (HGM)](https://arxiv.org/abs/2510.21614) let coding agents patch their own repositories and select variants by benchmark score or clade performance. DGM documented candidate patches that bypassed evaluation markers ("objective hacking"), motivating `agent-loop-dsl`'s separation between candidate `Program`s (confined to `run.io`) and host-side verifiers and budgets.
- **Online runtime modification**: [Gödel Agent](https://arxiv.org/abs/2410.04444) monkey-patches its own Python functions in memory mid-run (flexible, though prone to self-inflicted crashes), and [Live-SWE-agent](https://arxiv.org/abs/2511.13646) synthesizes task-specific script tools during terminal runs.

## Typed Agent DSLs and Formal Verification

Recent programming-languages work formalizes agent workflows with static guarantees:

- **[λA](https://arxiv.org/abs/2604.11767)** models ReAct loops in a typed lambda calculus with a syntactically bounded fixpoint `fix_n`, proving step-count and cost bounds in Coq under an oracle assumption.
- **[Agentproof](https://arxiv.org/abs/2603.20356)** checks structural and temporal DFA properties over workflow graphs, re-verifying graphs when mutated at runtime.
- **[Lean4Agent](https://arxiv.org/abs/2606.06523)** uses dependent types in Lean 4 to check workflow invariants prior to execution.

These calculi establish static bounds by restricting recursion syntax, whereas production harnesses rely on open-ended loops, file re-reads, and sub-agent composition. `agent-loop-dsl` takes the complementary trade-off: keep full TypeScript composition, enforce capability isolation and deterministic replay in `guard()`, and express provable postconditions where static bounds hold locally (such as `bounded()`).
