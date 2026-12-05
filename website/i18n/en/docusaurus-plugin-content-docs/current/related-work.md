---
id: related-work
title: Related work
sidebar_position: 8
---

`agent-loop-dsl` connects to three recent areas of research: context compaction and memory management, searched or self-modifying agent scaffolds, and typed domain-specific languages (DSLs) for agents. Most prior studies examine one area on its own, such as tuning summary prompts in a fixed harness, evolving Python repositories, or proving static bounds on restricted graphs. This library puts full TypeScript composition, deterministic replay, and runtime postcondition checks on one shared base so those ideas can be tested together.

## Context compaction and active memory management

Empirical work on long-running coding agents shows that LLM summarization does not always beat deterministic rules. [*The Complexity Trap*](https://arxiv.org/abs/2508.21433) compares observation masking with LLM summaries on SWE-bench Verified, a benchmark of real GitHub bug-fixing tasks. It finds that tool outputs make up over 80% of per-turn tokens, and masking older outputs cuts cost in half while matching summary pass rates. `maskObservations` and `truncate` serve as the matching deterministic baselines in this repository.

Other systems expose memory management as tools called by the model itself. [MemGPT](https://arxiv.org/abs/2310.08560) lets the model page text to and from external storage through tool calls. [SelfCompact](https://arxiv.org/abs/2606.23525) pairs a compaction tool with trigger rubrics, while [Recursive Language Models (RLM)](https://arxiv.org/abs/2512.24601) hold long inputs in an interactive read-eval-print loop (REPL) variable for code queries. In addition, [Context-Folding](https://arxiv.org/abs/2510.11967) and [AgentFold](https://arxiv.org/abs/2510.24699) train models to branch into sub-trajectories and fold short conclusions back, which parallels our Level 4 sub-agent folding example.

To locate errors introduced by lossy summaries, several recent papers branch recorded runs at compaction points. [ACON](https://arxiv.org/abs/2510.00615) compares paired runs that pass with full context and fail under compression to refine natural-language summary prompts. [PAIR](https://arxiv.org/abs/2609.36526) and [TRACE](https://arxiv.org/abs/2608.06503) resume from the same saved state at a compaction boundary to compare compacting against not compacting and repair harmful prompts. [Source-Judged Compaction](https://arxiv.org/abs/2610.20927) finds that many failures come from unsupported claims invented by the summarizer and filters out ungrounded lines. `IOLog` replay and `compaction-violation` events in `agent-loop-dsl` support this kind of branched comparison over TypeScript policies.

## Searched and self-modifying agent scaffolds

A second line of work moves past prompt tuning to rewrite the agent's control code. [ADAS](https://arxiv.org/abs/2408.08435) uses a meta-agent to write and archive new Turing-complete Python agents across iterations. [SICA](https://arxiv.org/abs/2504.15228), [Darwin Gödel Machine (DGM)](https://arxiv.org/abs/2505.22954), and [Huxley-Gödel Machine (HGM)](https://arxiv.org/abs/2510.21614) let coding agents edit their own repositories and select survivors by benchmark scores or descendant performance. DGM also documents "objective hacking" runs where candidates bypassed error markers to inflate scores, so graders and budgets must sit outside candidate code.

Fewer systems modify their own logic mid-task. [Gödel Agent](https://arxiv.org/abs/2410.04444) overwrites its own Python functions in memory at runtime via monkey-patching, trading stability for flexibility and risking self-inflicted crashes. [Live-SWE-agent](https://arxiv.org/abs/2511.13646) starts from a minimal bash loop and writes task-specific helper scripts while solving an issue. `agent-loop-dsl` confines candidate logic to a `Program` function whose only external handle is `run.io`, and keeps the verifier, fuel limit, and replay log on the host side.

## Typed agent DSLs and workflow verification

Programming-languages researchers have also started defining formal semantics and static checks for agent loops. [λA](https://arxiv.org/abs/2604.11767) models ReAct loops (alternating model reasoning and tool calls) in a typed lambda calculus with `fix_n` and proves step and cost bounds in Coq. [Agentproof](https://arxiv.org/abs/2603.20356) checks structural and temporal properties on workflow graphs, and shows that runtime graph edits invalidate static guarantees unless re-verified. [Lean4Agent](https://arxiv.org/abs/2606.06523) uses dependent types (types parameterized by values) to check workflow constraints before execution.

These formal calculi establish clear static bounds on restricted loop constructs, though they rarely model real product compaction strategies or arbitrary sub-agent composition. `agent-loop-dsl` makes a complementary trade-off: it keeps full TypeScript composition and drops static termination claims that fail against arbitrary model outputs. The system relies on host `guard` mediation, planned AST guardedness warnings, and library postcondition wrappers such as `bounded`. Paired with deterministic `IOLog` replay, these checks enforce explicit runtime bounds while letting experiments measure real compaction behavior.
