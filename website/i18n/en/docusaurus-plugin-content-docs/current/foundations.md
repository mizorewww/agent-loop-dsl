---
id: foundations
slug: /foundations
title: Foundations
description: A short primer on coding-agent loops, context windows, and context compaction.
---

This page introduces the three background concepts behind `agent-loop-dsl`: the agent loop, the context window, and context compaction. If you already build LLM agents, skip ahead to [Quickstart](./quickstart) or [Choose and Combine Styles](./guides/choose-and-combine-styles).

## The Agent Loop

A coding agent is a language model that calls tools (`bash`, `read`, `edit`, `write`) in a loop until a task is finished:

```ts
// Conceptual trace of a 4-turn coding run:
// Turn 1: [user(task)] -> model calls read("src/app.ts") -> tool result appended
// Turn 2: [..., reply1, result1] -> model calls edit("src/app.ts") -> tool result appended
// Turn 3: [..., reply2, result2] -> model calls bash("bun test") -> tool result appended
// Turn 4: [..., reply3, result3] -> model replies with summary and no tool calls -> stop
```

On every turn, the harness sends the conversation history (`messages`) to the model, executes any requested tool calls, appends both the assistant reply and the tool results to `messages`, and repeats until its stop condition holds.

## Context Windows and Tokens

Language models process text in **tokens** (roughly 3.5 to 4 characters of English text or code per token) up to a fixed **context window** (for example, `65_536` or `131_072` tokens).

Every turn sends the entire active message list back to the model:

- File reads, test logs, and compiler tracebacks accumulate in `messages`. On multi-file tasks, tool outputs routinely account for over 80% of total prompt tokens.
- Providers cache the unchanged prefix of `messages` across turns (`cacheRead`), charging a lower rate when earlier messages stay byte-identical.
- Once `messages` plus the system prompt and tool declarations exceed the model's context window, the API rejects the request unless older history is shortened.

## Context Compaction

**Context compaction** is any transformation that shrinks or filters `messages` so the agent can keep working within its window budget. Production coding harnesses use three main mechanisms:

- **Observation masking**: Replace older tool outputs with a one-line placeholder (`Old environment output: (142 lines omitted)`) while keeping the assistant's reasoning and recent outputs intact.
- **Truncation**: Drop the oldest turns at safe message boundaries while pinning the original user task at the top.
- **Summarization**: Ask a model to condense older turns into a structured handoff summary, optionally re-attaching recent turns or active files.

In `agent-loop-dsl`, all three mechanisms share a single function signature (`Rewrite`), and you choose whether a compaction filters only the current turn's prompt (`view`) or permanently rewrites stored history (`remember`). See [Concepts](./concepts) for how these two phases interact.
