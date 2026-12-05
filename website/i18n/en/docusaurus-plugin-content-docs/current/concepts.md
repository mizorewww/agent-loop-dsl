---
id: concepts
title: Core concepts and the loop
sidebar_position: 2
---

An agent in `agent-loop-dsl` has no hidden global state and uses no class inheritance. The library organizes its code around three questions: how a program reaches the outside world, how one turn moves messages, and how small steps combine into styles. Four definitions form the core: the entry function `Program`, the external interface `IO`, the turn runner `loop`, and the message transformer `Rewrite`. Top-level `src/dsl.ts` re-exports these types alongside every built-in step.

## Program signature, capabilities, and guard (World and IO)

In systems security, a "capability" is an object or function reference handed to a program from the outside. A piece of code can perform an external operation only if it holds a reference for that operation. In `src/core/types.ts`, every complete agent is an async `Program` function. It takes a `task` prompt string and a `run` handle, and returns the final message list, turn count, and exit reason.

An agent program does not import HTTP clients or filesystem modules directly, so its sole link to the outside world is `run.io`. Underneath `io` sits the `World` interface implemented in `src/pi.ts`, which exposes three operations. `llm` sends a request to the language model, `tool` executes a model-issued tool call, and `readFile` lets compaction steps read a current file from disk by path.

```ts
// Excerpt from src/core/types.ts
export interface World {
  llm(req: LLMRequest, signal?: AbortSignal): Promise<AssistantMessage>;
  tool(call: ToolCall, ctx: ToolContext, signal?: AbortSignal): Promise<ToolResult>;
  readFile(path: string, signal?: AbortSignal): Promise<string | undefined>;
  model: Model<Api>;
  tools: readonly ToolInfo[];
}

export type Program = (task: string, run: Run) => Promise<Result>;
```

Before starting an agent, the host calls `guard` in `src/core/run.ts` to wrap `World` into an `IO` object. Regardless of how an agent's control flow is written, every model call, tool execution, file read, and script call passes through `guard`. Each call deducts 1 unit from a call budget called `fuel` (default `3000`, throwing `OutOfFuel` once exhausted). `guard` also emits typed events for logs and `tally()` counters, and appends each request and response to an `IOLog` array. In container benchmarks, test grading scripts run outside `IO`, so no agent program can inspect or alter its grader.

Routing all external calls through `guard` also provides deterministic record and replay. When you pass an earlier `IOLog` via `replay`, `guard` compares each outgoing request against the next finished (`done`) entry, skipping any incomplete call from an aborted run. Whenever the request matches, `guard` returns the saved response without touching the network or running shell commands. Request comparison ignores message `timestamp` fields, so replays run on a later day still match.

As soon as an edit to your compaction rule causes a request to differ from the log, `guard` switches back to the live `World` from that call onward. Inside `pi-sdk`, token estimation compares message timestamps against the latest assistant reply to pick a usage baseline. To keep those comparisons identical during replay, `stampAfter` in `src/lib/msg.ts` numbers inserted messages with increasing integers instead of reading the system clock.

```ts
// Record a live run through guard, then replay it offline
const recorded: IOLog = [];
const liveIO = guard(world, { fuel: 3000, record: recorded });
const firstRun = await myProgram("Fix the null pointer in login", { io: liveIO, window: 65_536 });

const replayIO = guard(world, { fuel: 3000, replay: recorded });
const secondRun = await myProgram("Fix the null pointer in login", { io: replayIO, window: 65_536 });
```

## The five-role loop (src/loop.ts)

Most coding agents run on the `loop` function in `src/loop.ts`. The conversation "transcript" (typed as `Messages`) is a time-ordered array of messages. It holds the user task, assistant replies (including tool calls), and tool outputs. On each turn, messages pass through five single-purpose role functions: `view`, `think`, `act`, `stop`, and `remember`.

At the start of a turn, `view` builds `context`, the message list the model sees on this turn. Next, `think` sends `context` to the model to get a `reply`, and `act` runs any tool calls in `reply` to produce `results`. The loop appends `reply` and `results` to `messages` and calls `stop` to check whether the task is done. When `stop` returns `false`, the loop calls `remember` to update `messages` and starts the next turn.

```ts
// Concrete example of how Messages grows across one turn
const messagesBeforeTurn = [
  { role: "user", content: "Fix the null pointer error in auth.ts", timestamp: 1 },
];

// After think and act append their outputs; if the next reply has no toolCall, stop returns true
const messagesAfterTurn = [
  { role: "user", content: "Fix the null pointer error in auth.ts", timestamp: 1 },
  { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "bun test" } }], timestamp: 2 },
  { role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "FAIL auth.test.ts" }], timestamp: 3 },
];
```

```mermaid
flowchart LR
  M["messages (full transcript)"] --> V["1. view (build turn context)"]
  V --> T["2. think (call model)"]
  T -->|"context overflow"| O["remember (overflow: true)"]
  O --> V
  T -->|"normal reply"| A["3. act (run tool calls)"]
  A --> C["append reply + results"]
  C --> S{"4. stop (done?)"}
  S -->|"true"| R["return completed"]
  S -->|"false"| M2["5. remember (rewrite history)"]
  M2 --> M
```

Below is the complete source of `src/loop.ts`, where two details shape runtime behavior. The model client retries transient network errors automatically, but when a prompt exceeds the model's physical limit (`isContextOverflow`), the loop calls `remember` with `overflow: true` right away. If overflow happens more than twice in a row or compaction fails to reduce tokens, the loop returns `reason: "context_overflow"`. In addition, `remember` sits after `stop`, so when the model answers on the final turn, the loop returns without an extra compaction call.

```ts
// src/loop.ts
export interface Roles { view: Rewrite; think: Think; act: Act; stop: Stop; remember: Rewrite }

export async function loop(r: Roles, messages: Messages, ctx: Ctx): Promise<Result> {
  let overflows = 0;
  for (let turn = 1; ; turn++) {
    ctx.turn = turn;
    const context = await r.view(messages, ctx);
    const reply = await r.think(context, ctx);

    if (isContextOverflow(reply, ctx.io.model.contextWindow)) {
      const compacted = await r.remember(messages, { ...ctx, overflow: true });
      if (++overflows > 2 || messageTokens(compacted) >= messageTokens(messages)) return { messages, turns: turn, reason: "context_overflow" };
      messages = compacted;
      continue;
    }

    overflows = 0;
    const results = await r.act(reply, { ...ctx, context });
    messages = [...messages, reply, ...results];
    ctx.io.emit({ type: "turn", turn, reply, results });

    if (r.stop({ reply, results, messages, turn })) return { messages, turns: turn, reason: "completed" };
    messages = await r.remember(messages, ctx);
  }
}
```

## Rewrite in view (projection) versus remember (permanent update)

Among the roles, `view`, `remember`, and the pre-loop `init` step share the `Rewrite` function type. A `Rewrite` takes the current message array `msgs` and `ctx`, and returns a new message array. Whether it acts as a per-turn read-only "projection" or permanently overwrites history depends on which slot holds it. Before each call, `agent(spec)` sets `ctx.phase` to the active phase name so logs separate projections from permanent compactions.

When you place a `Rewrite` in `view`, its return value is assigned only to the local `context` variable for that turn. The model sees the filtered messages on that call, while the stored `messages` array stays intact for later turns and session logs. When you place the same `Rewrite` in `remember`, the loop overwrites `messages` with the returned array. Once older messages are dropped or summarized in `remember`, they are gone from every later turn.

```ts
import { agent, maskObservations, truncate } from "./dsl";

// In view (projection): hide older tool outputs per request, while keeping messages intact
export const maskedOnly = agent({
  view: maskObservations({ keepLast: 5 }),
});

// In remember (permanent update): past 80% of the window, drop older messages down to ~50%
export const truncatedHistory = agent({
  remember: truncate({ threshold: 0.8, target: 0.5 }),
});
```

## Building styles from steps with agent(spec)

Most coding agents call the model, execute tools, and check stopping conditions in the same way. To avoid repeating boilerplate, `agent(spec)` in `src/agent.ts` supplies defaults for every slot. It uses the `CODING_AGENT` system prompt and exposes the four coding tools through `direct`. For the loop roles, `think`, `act`, and `stop` default to `llm`, `runTools()`, and `noToolCalls`, while `init`, `view`, and `remember` return `msgs` unchanged.

With those defaults set, the codebase splits `src/steps/` (steps) from `src/styles/` (styles). Each step handles one focused job, such as `maskObservations` for hiding old tool outputs, `piCompact` for summarizing near the window limit, or `reflectOnErrors` for nudging after repeated tool errors. The `init`, `view`, and `remember` slots accept arrays of functions and run them left to right. A style is a `Program` built by passing selected steps to `agent(spec)`.

When steps inside one agent need shared mutable state across turns, `agent` accepts a factory function `agent(() => spec)`. At the start of each task, the runner calls that factory to allocate fresh local variables inside a closure. Concurrent or sequential runs therefore keep separate state automatically. In `src/styles/plan-execute.ts` below, `current` holds the plan drafted in `init` for `view` to pin each turn, while `remember` chains `piCompact()` and `reflectOnErrors(3)`.

```ts
// src/styles/plan-execute.ts
export default agent(() => {
  let current = "";
  return {
    init: plan((p) => (current = p)),
    view: [maskObservations({ keepLast: 8 }), showPlan(() => current)],
    remember: [piCompact(), reflectOnErrors(3)],
  };
});
```
