---
id: changing-the-loop
slug: /changing-the-loop
title: Change the Loop
description: Modify start() loops directly — reminders vs enforced tests, steering and cancellation, sequential tools, sampling, upfront plans, delegation, and migrating from agent(spec).
---

With `start()`, changing control flow takes only ordinary variables, `if` branches, and `await` calls (see [Concepts](./concepts) for the turn lifecycle).

## Reminder vs. Enforced Testing

`toolCalls(reply).length === 0` only means the model stopped calling tools, not that tests passed. Never name a one-time nudge flag `verified`.

### One-time reminder (not verification)

```ts
// Declare `let reminded = false;` before the loop; after `history = [...history, reply, ...results];`:
if (toolCalls(reply).length === 0) {
  if (reminded) return { messages: history, turns: turn, reason: "completed" };
  reminded = true;
  history = [...history, user("Before finishing, run the tests and confirm they pass.", history)];
  history = await session.remember(history, turn, piCompact());
  continue;
}
```

The model can still reply without running anything on the next turn, so this is only a reminder.

### Host-enforced `bun test` before stopping

Run the test command yourself through `run.io.tool` when the model stops calling tools, and only return `reason: "completed"` when `!check.isError`. On failure, append the output as a `user` message (never an orphan `toolResult`):

```ts title="enforced-test-check.ts"
import { piCompact, start, textOf, toolCalls, user, type Program } from "./src/dsl";

const main: Program = async (task, run) => {
  const session = start(task, run);
  let history = [session.task];

  for (let turn = 1; ; turn++) {
    const reply = await session.query(history);
    if (session.isOverflow(reply)) {
      const smaller = await session.recover(history, turn, piCompact());
      if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
      history = smaller;
      continue;
    }

    const results = await session.execute(reply, history, turn);
    history = [...history, reply, ...results];

    if (toolCalls(reply).length === 0) {
      const check = await run.io.tool(
        { type: "toolCall", id: `test-check-${turn}`, name: "bash", arguments: { command: "bun test" } },
        { assistant: reply, messages: history },
        run.signal,
      );
      if (!check.isError) return { messages: history, turns: turn, reason: "completed" };
      history = [...history, user(`Tests failed:\n${textOf(check)}\nFix the failures and try again.`, history)];
    }

    history = await session.remember(history, turn, piCompact());
  }
};

export default main;
```

```bash
dslh --model anthropic/claude-sonnet-4-5 --program enforced-test-check.ts --instruction task.md --cwd ./repo
```

Two caveats: `!check.isError` confirms the command's exit status, not proof of overall correctness (a weak suite can still pass); under `--replay`, a matching recorded entry returns the saved result and **does not re-run tests on disk**.

## Steer or cancel a running loop

The model asks to read `a.ts` and `b.ts`. During the first read, the user adds “Compare the two files.” Let both reads finish so the model can use both results to answer the new request. That's **steering**. If the user presses Stop, the host sends a cancellation signal immediately. That's **abort**.

Run the [offline demo](https://github.com/mizorewww/agent-loop-dsl/blob/main/examples/steering-demo.ts) from the repository root. The scripted model and tools need no API key.

```bash
bun examples/steering-demo.ts
bun examples/steering-demo.ts --abort
```

The first command prints the message order in the second request. The final `user` message carries the new instruction.

```text
user → assistant → toolResult → toolResult → user
```

The second command cancels after the model requests the reads and before either starts. It prints `Tool calls started: 0`. The `--abort` flag belongs to the demo script.

### Deliver one instruction on the next turn

The host creates a queue and a controller for each run. The [example ReAct loop](https://github.com/mizorewww/agent-loop-dsl/blob/main/examples/steering.ts) defines its own third parameter, `inbox`.

```ts
const inbox: string[] = [];
const controller = new AbortController();
const running = react("Read a.ts and b.ts.", { io, signal: controller.signal }, inbox);

// When the user sends another instruction
inbox.push("Compare the two files.");

const result = await running;
```

Look at two places in the loop. Before each `query`, take the oldest instruction. The previous turn has already finished `remember`, so the new message reaches the model intact.

```ts
const instruction = inbox.shift();
if (instruction !== undefined) history = [...history, user(instruction, history)];
```

At the end of the turn, append the reply and the entire batch of tool results before deciding whether to stop. Even a text-only reply leaves the loop running if an instruction arrived during generation.

```ts
history = [...history, reply, ...results];
if (toolCalls(reply).length === 0 && inbox.length === 0) {
  return { messages: history, turns: turn, reason: "completed" };
}
```

This timing follows Pi 1.8.0's [steering queue](https://github.com/earendil-works/pi/blob/v1.8.0/packages/agent/src/agent.ts#L308-L351) and [end-of-turn handling](https://github.com/earendil-works/pi/blob/v1.8.0/packages/agent/src/agent-loop.ts#L267-L310). Once the loop returns, adding to the queue has no effect until the host starts a new run.

### Cancel work in progress

When the user presses Stop, the host calls `controller.abort()`. The session passes `run.signal` to the model and tools. The loop also calls `signal?.throwIfAborted()` after `query` so a late model reply cannot start a batch of tools after cancellation.

Cancellation rejects `running`. The host handles cancellation in `catch` and rethrows other errors. The set of `Result.reason` values stays the same. Tools already running can stop only as quickly as they respond to the signal. Completed writes stay on disk. To stop a write, request cancellation immediately. Queued instructions take effect on the next turn.

## Run Tool Calls Sequentially

Pass `{ parallel: false }` to `session.execute` to run multiple tool calls in one reply one at a time:

```ts
const results = await session.execute(reply, context, turn, { parallel: false });
```

## Sample Two Replies Before Acting

`session.query(context)` does not commit a turn, so you can query twice on the same `context` and execute only the chosen reply (both calls burn fuel; `session.execute` still emits 1 `turn` event):

```ts
const a = await session.query(context);
const b = await session.query(context);
if (session.isOverflow(a) || session.isOverflow(b)) {
  const smaller = await session.recover(history, turn, piCompact());
  if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
  history = smaller;
  continue;
}
const reply = toolCalls(a).length >= toolCalls(b).length ? a : b;
const results = await session.execute(reply, context, turn);
```

## Draft an Upfront Plan and Pin It

Ask for a plan once, then pin it to each request. The plan stays in a local variable. Only the tool results and replies get appended to history.

```ts
const session = start(task, run, {
  remember: [piCompact(), reflectOnErrors(3)],
});
let history = [session.task];

const plan = await session.ask(history, PLAN_PROMPT);
const view = [maskObservations({ keepLast: 8 }), showPlan(plan)];
```

Use `const context = await session.view(history, turn, view)` on each turn. The [built-in style](https://github.com/mizorewww/agent-loop-dsl/blob/main/src/styles/plan-execute.ts) passes the same `view` and `remember` policies to `agent`.

## Delegate Subtasks to Another `Program`

Built-in `styles` are plain `Program`s. Pass the same `run` to share fuel, events, and replay logs, keeping only concise summaries in the parent's `history`:

```ts
const rawPlan = await session.ask([session.task], "Write a numbered plan with at most 3 steps. Do not call tools.");
let notes = "";
for (const step of rawPlan.split("\n").filter((l) => /^\s*\d+[.)]/.test(l)).slice(0, 3)) {
  const sub = await styles.pi!(`${task}\n\nExecute ONLY: ${step}\nNotes:${notes}`, run);
  const last = sub.messages.findLast((m) => m.role === "assistant");
  notes += `\n- ${step} -> ${last ? textOf(last).slice(0, 200) : "(no reply)"}`;
}
let history = [session.task, handoffMessage("delegation-notes", `Done:${notes}\nVerify and finish.`, [session.task])];
// Continue with a normal wrap-up loop
```

## Migrating from `agent(spec)`

| Old `agent(spec)` field | Explicit `start()` equivalent |
| :--- | :--- |
| `system` / `tools` / `window` | `start(task, run, { system, tools, window })` |
| `agent(() => { ... })` closures | Local `let` variables inside your `Program` |
| `init` | `session.ask(history, prompt)` or setup before the loop |
| `view` | `const context = await session.view(history, turn, rewrite)` |
| `think` | `await session.query(context)` (or `run.io.llm` directly) |
| `act` | `await session.execute(reply, context, turn, { parallel })` |
| `stop` | `if (...) return { messages: history, turns: turn, reason: "completed" };` |
| `remember` / overflow recovery | `session.remember(history, turn, rw)` and `session.recover(history, turn, rw)` |

`agent(spec)` and `loop()` remain supported as optional shortcuts; see [Core API Reference](./reference/agent-and-core).
