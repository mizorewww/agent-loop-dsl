---
id: concepts
title: Core concepts and the loop
sidebar_position: 2
---

An agent in `agent-loop-dsl` has no hidden global state and no class hierarchy to subclass. The library organizes everything around three plain questions: how a program touches the outside world, how a single turn moves messages through the model and tools, and how small reusable functions combine into complete agent styles. Once you know the four types `Program`, `IO`, `loop`, and `Rewrite`, you can read every file under `src/` directly. Every helper and built-in step exported from `src/dsl.ts` plugs into one of those four types.

## Programs, capabilities, and guard (World and IO)

In systems security, a "capability" is an object reference handed to a program from the outside: the program can perform an external action only if it holds a function reference for that action. In `src/core/types.ts`, a complete agent has the type `Program = (task: string, run: Run) => Promise<Result>`, taking a task string and a runtime handle `run` and returning the final message list, turn count, and exit reason. A program does not import network clients or filesystem modules on its own; its sole link to the outside world is `run.io`. Beneath `io` sits the raw `World` interface (implemented in `src/pi.ts`), which exposes three operations: `llm` to call the language model, `tool` to execute one tool call, and `readFile` to read the current text of a file on disk.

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

Before handing a `World` to a program, the host wraps it with `guard(world, options)` from `src/core/run.ts` to produce an `IO` object. Think of `guard` as the single turnstile at the entrance of a building: no matter how complex an agent's control flow gets, every model call, tool call, file read, and code-mode script has to pass through it. On each call, the turnstile deducts one unit of `fuel` (default `3000`, throwing `OutOfFuel` when the counter drops below zero), emits a typed event for live logging and `tally()` metrics, and appends the request and response to an `IOLog` array. Because benchmark grading runs in an external container harness outside `IO`, no agent program can inspect or tamper with its own test grader.

Routing every side effect through `guard` also gives the library deterministic record and replay. When you pass a previously recorded `IOLog` via the `replay` option, `guard` compares each outgoing request against the next recorded entry (ignoring message `timestamp` fields so runs made on different days still match) and returns the saved response without touching the network or running shell commands. As soon as an edit to your compaction logic causes a request to differ from the log, `guard` switches back to the live `World` from that point onward. To keep token estimates and compaction triggers identical during replay, `stampAfter` in `src/lib/msg.ts` stamps synthesized messages with monotonically increasing integers instead of reading the wall clock.

```ts
// Record a live run through guard, then replay it offline with zero network calls
const recorded: IOLog = [];
const liveIO = guard(world, { fuel: 3000, record: recorded });
const firstRun = await myProgram("Fix the null pointer in login", { io: liveIO, window: 65_536 });

const replayIO = guard(world, { fuel: 3000, replay: recorded });
const secondRun = await myProgram("Fix the null pointer in login", { io: replayIO, window: 65_536 });
```

## The five-role loop (src/loop.ts)

Most coding agents share the outer cycle implemented in `src/loop.ts` by `loop(roles, messages, ctx)`. Here the conversation "transcript" (typed as `Messages`, the ordered list of user prompts, assistant replies, and tool outputs) flows through five single-purpose role functions: `view`, `think`, `act`, `stop`, and `remember`. At the start of a turn, `view` builds the message list the model should see right now, `think` sends that list to the model to get one `reply`, and `act` runs any tool calls inside `reply` to produce `results`. Next, the loop appends `reply` and `results` to `messages` and asks `stop` whether the task is finished. When `stop` returns `false`, the loop calls `remember` to rewrite `messages` before starting the next turn.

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

Below is the complete source of `src/loop.ts`. Two details in this thirty-line function shape how every style behaves. First, if the model provider rejects a request because the prompt exceeded the model's real context limit (`isContextOverflow`), the loop skips ordinary retries and calls `remember` with `overflow: true` to compact right away. When overflow happens more than twice in a row or compaction fails to reduce tokens, the loop exits cleanly with `reason: "context_overflow"`. Second, `remember` sits after `stop`, so when the model answers on the final turn without issuing tool calls, the loop returns immediately without wasting a summary call.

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
      if (++overflows > 2 || tokens(compacted) >= tokens(messages)) return { messages, turns: turn, reason: "context_overflow" };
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

## Rewrite in view (projection) versus remember (destructive)

Among the roles, `view` and `remember` (along with `init`, which runs once before turn 1) share one function type: `type Rewrite = (msgs: Messages, ctx: Ctx) => Messages | Promise<Messages>`. A `Rewrite` takes the current message array and `ctx`, and returns a new message array. Whether that transformation temporarily hides text for one call or permanently alters the conversation depends entirely on which slot you place it in. Before invoking a rewrite, `agent(spec)` tags `ctx.phase` as `"init"`, `"view"`, or `"remember"` so event logs can tell projections and permanent compactions apart.

An everyday notebook analogy makes the difference concrete. Placing a `Rewrite` in `view` is like laying a cutout stencil over a notebook page when you read it: for this turn, the model sees only what shows through the cutout, while the underlying `messages` array stays complete in memory and in the saved session transcript. Placing the same `Rewrite` in `remember` is like cutting old pages out of the notebook and taping in a short summary: the loop overwrites `messages` with the returned list, and the dropped turns are gone for every turn that follows.

```ts
import { agent, maskObservations, truncate } from "./dsl";

// In view: hide tool outputs older than the last 5 turns, while keeping the full transcript intact
export const maskedOnly = agent({
  view: maskObservations({ keepLast: 5 }),
});

// In remember: past 80% of the window, permanently drop the oldest messages down to 50%
export const truncatedHistory = agent({
  remember: truncate({ threshold: 0.8, target: 0.5 }),
});
```

## Building styles from steps with agent(spec)

Filling out all five roles by hand for every experiment would repeat a lot of boilerplate, since most coding agents think, run tools, and stop in the exact same way. `agent(spec)` in `src/agent.ts` supplies sensible coding-agent defaults for every slot: `CODING_AGENT` as the system prompt, `direct` for exposing the four coding tools, `llm` for `think`, `runTools()` for `act`, `noToolCalls` for `stop`, and pass-through functions for `init`, `view`, and `remember`. A configuration object only needs to name the slots where it departs from those defaults.

With defaults in place, the codebase separates `steps` (`src/steps/`) from `styles` (`src/styles/`). A step is one small, focused building block, such as `maskObservations` for hiding old tool outputs, `reflectOnErrors` for appending a warning after three failed tool calls in a row, or `codexCompact` for summarizing history at 90% of the window. The `init`, `view`, and `remember` slots each accept either a single `Rewrite` or an array of them, which `agent(spec)` chains left to right so each step receives the previous step's output. A style is a `Program` built by snapping one or more steps into `agent(spec)`, usually in under ten lines.

When two steps in the same agent need to share mutable per-run state, `agent` also accepts a factory function `agent(() => spec)`. The runner calls that factory fresh at the start of each `Program` invocation, giving every run its own private closure variables so concurrent or back-to-back runs never leak state into one another. In `src/styles/plan-execute.ts` below, the local variable `current` receives the numbered plan created during `init` and feeds it into `showPlan` inside `view` on every turn, while `remember` chains `piCompact()` with `reflectOnErrors(3)`.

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
