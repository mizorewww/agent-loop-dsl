---
id: concepts
slug: /concepts
title: Concepts
description: How Program, io, the five loop roles, and view vs remember fit together.
---

Every agent in `agent-loop-dsl` is a `Program` whose side effects pass through `io`, and most programs are built with `agent()` by plugging `Rewrite` functions into `view` and `remember`:

```ts
import { agent, codexCompact, maskObservations } from "./src/dsl";

// agent() returns a Program: (task: string, run: Run) => Promise<Result>
export const myStyle = agent({
  view: maskObservations({ keepLast: 5 }),     // projection for this turn only
  remember: codexCompact({ threshold: 0.9 }),  // destructive rewrite of stored history
});
```

## `Program` and `io`

A `Program` is an async function from a task string and a `Run` handle to a `Result`:

```ts
type Program = (task: string, run: Run) => Promise<Result>;
```

Programs do not import HTTP clients, filesystem modules, or child processes directly. Instead, they reach the outside world solely through `run.io` (`IO`), which wraps a `World` implementation inside `guard()`:

| Capability | What it does | Fuel cost |
| :--- | :--- | :--- |
| `io.llm(req, signal?)` | Calls the language model with `system`, `messages`, `tools`, and `options`. | 1 unit |
| `io.tool(call, ctx, signal?)` | Executes one declared coding tool (`bash`, `read`, `edit`, `write`). | 1 unit |
| `io.readFile(path, signal?)` | Reads current file contents directly from the workspace (used by `claudeCodeCompact`). | 1 unit |
| `io.script(call, run)` | Wraps a `codemode` QuickJS execution as one recorded step; nested `io.tool` calls burn fuel individually. | 1 unit + nested calls |
| `io.emit(event)` | Emits typed `Event` records (`turn`, `compaction`, `compaction-violation`, `bounded-fallback`) to the log sink. | 0 units |

Routing all side effects through `io` gives you three properties without restricting TypeScript syntax:

1. **Runtime fuel bound**: Every `io` call decrements `fuel`; exhausting it throws `OutOfFuel` (CLI exit code `2`).
2. **Deterministic replay**: `guard()` records every call into an `IOLog` and serves recorded responses on `--replay` as long as requests match.
3. **Function composition**: Because every style is a `Program`, a parent `Program` can invoke `await styles.pi!(subtask, run)` as a sub-agent, automatically sharing the parent's `io` fuel counter, telemetry stream, and replay log.

## The Loop and Its Five Roles

`agent(spec)` initializes `ctx`, runs `init` once on `[user(task)]`, and hands control to `loop(roles, messages, ctx)`:

```mermaid
flowchart TD
  Init["init([user(task)], ctx)"] --> View["1. view(messages, ctx) -> context"]
  View --> Think["2. think(context, ctx) -> reply"]
  Think --> Ovf{"Context overflow?"}
  Ovf -- "Yes" --> CompactOvf["remember(messages, { ...ctx, overflow: true })"]
  CompactOvf --> Shrunk{"Shrank & <= 2 overflows?"}
  Shrunk -- "Yes" --> View
  Shrunk -- "No" --> ExitOvf["Return reason: context_overflow"]
  Ovf -- "No" --> Act["3. act(reply, { ...ctx, context }) -> results"]
  Act --> Append["messages = [...messages, reply, ...results]"]
  Append --> Stop{"4. stop(turnInfo)?"}
  Stop -- "Yes" --> ExitOk["Return reason: completed"]
  Stop -- "No" --> Remember["5. remember(messages, ctx) -> messages"]
  Remember --> View
```

Each role has a small default implementation, so a style specifies only what differs:

- **`init`** (`Rewrite | Rewrite[]`, default: identity): Runs once before turn 1 (for example, `plan()` asks for a numbered plan before any tool call).
- **`view`** (`Rewrite | Rewrite[]`, default: identity): Computes `context`, the temporary message list shown to `think` on the current turn.
- **`think`** (`Think`, default: `llm`): Calls `ctx.io.llm` on `context` with `ctx.system` and the style's declared tools.
- **`act`** (`Act`, default: `runTools()`): Executes tool calls in `reply` (in parallel unless `parallel: false`, a tool is local, or `executionMode === "sequential"`). Replies cut off by `stopReason === "length"` receive error `toolResult`s instead of executing truncated arguments.
- **`stop`** (`Stop`, default: `noToolCalls`): Inspects `{ reply, results, messages, turn }` and returns `true` when the loop should exit with `reason: "completed"`.
- **`remember`** (`Rewrite | Rewrite[]`, default: identity): Rewrites `messages` at the end of every non-stopping turn, persisting its output to all later turns.

**Overflow recovery**: When the model API returns a real context-window overflow, `loop()` skips `act` and calls `remember(messages, { ...ctx, overflow: true })`. Inside `defineCompaction`, `ctx.overflow` forces compaction to run even if its normal `when` predicate had not fired yet. If `messageTokens(compacted) >= messageTokens(messages)` or more than 2 consecutive overflows happen, `loop()` stops cleanly with `reason: "context_overflow"`.

## `view` vs `remember`

Both `view` and `remember` accept the exact same `Rewrite` type:

```ts
type Rewrite = (msgs: Messages, ctx: Ctx) => Messages | Promise<Messages>;
```

Where you place a `Rewrite` determines whether it acts as a temporary lens or a permanent history edit:

| Property | `view` (projection) | `remember` (destructive rewrite) |
| :--- | :--- | :--- |
| **Stored `messages` array** | Untouched; full transcript stays in memory. | Replaced by the returned `Messages` array. |
| **When it runs** | Start of every turn, before `think`. | End of every non-final turn (and on overflow). |
| **Prompt cache behavior** | Mutating an older message each turn (such as sliding a mask window) invalidates the cached prefix from that position onward. | Prefix stays append-only between compactions (high cache hit rate), then resets once when compaction rewrites history. |
| **`summary.json` counter** | Increments `projections`. | Appends to `compactions` and records `contracts.postFractions`. |
| **Typical steps** | `maskObservations`, `showPlan` | `piCompact`, `codexCompact`, `claudeCodeCompact`, `geminiCompact`, `truncate`, `bounded`, `reflectOnErrors` |

You can combine both in one agent: use a fast, zero-LLM projection in `view` to keep routine turns lean, and a `remember` compaction to fold older turns once the transcript nears the context window:

```ts
import { agent, maskObservations, piCompact } from "./src/dsl";

export default agent({
  view: maskObservations({ keepLast: 8 }),
  remember: piCompact(),
});
```
