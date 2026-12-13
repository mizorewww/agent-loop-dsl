---
id: foundations
slug: /foundations
title: Foundations
description: Trace a 4-turn coding task, distinguish context, history, and IO logs, and compact messages with ordinary variables.
---

This page explains how a coding-agent loop runs in `agent-loop-dsl`. If you already know these basics, jump straight to [Quickstart](./quickstart).

## A 4-Turn Coding Task

A coding agent runs a language model in a loop with tools (`read`, `edit`, `bash`, `write`):

```text
Turn 1: request [user("Fix src/app.ts test")] -> reply1: read("src/app.ts") -> result1
Turn 2: request [user, reply1, result1]       -> reply2: edit("src/app.ts") -> result2
Turn 3: request [..., reply2, result2]        -> reply3: bash("bun test")   -> result3
Turn 4: request [..., reply3, result3]        -> reply4: summary (no calls) -> stop
```

Each request includes the current messages, system prompt and tool definitions. On a normal turn, `session.execute` runs the tools requested in `reply`. The loop then appends the reply and results together to `history`. A final text-only reply follows the same path with an empty results array.

## Context, History, and IO Logs

- **`history`**: the working message list carried across turns; each reply and tool result is immutably appended without mutating earlier arrays.
- **`context`**: the message list sent for the current turn. The model's full input also includes the system prompt and tool definitions.
- **IO log**: written only when `--record` is enabled. It records guarded `llm`, `tool`, `read`, and `script` calls rather than an unconditionally complete trace of every event.

## Context Windows and Compaction

Each model API enforces a fixed **context window** (token limit) shared by the system prompt, tool definitions, and `context`. File reads, command output, and errors pile up across turns; once a request exceeds that window, the API rejects it unless older messages are shortened:

- **Observation masking**: replace older tool outputs with a short placeholder while keeping assistant reasoning and recent results.
- **Truncation**: drop the oldest turns at valid message boundaries while keeping the original user task.
- **Summarization**: ask a model to condense older turns into a brief handoff summary.

Whether compaction affects only the current request or future turns too is just ordinary variable assignment:

```ts
// Current turn only: build a shorter context, leave history intact
const context = await session.view(history, turn, mask);

// Future turns too: reassign history to the compacted list
history = await session.remember(history, turn, compact);
```

See [Concepts](./concepts) for how these pieces fit together across a full run.
