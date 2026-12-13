---
id: changing-the-loop
slug: /changing-the-loop
title: Change the Loop
description: Modify start() loops directly — reminders vs enforced tests, sequential tools, sampling, upfront plans, delegation, and migrating from agent(spec).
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

`session.ask(history, prompt)` fetches a plain-text plan via `askInContext` (tools off, no `turn` event); prepend it to `context` each turn and pass an array to `session.remember`:

```ts
const plan = await session.ask(history, "Before acting, write a short numbered plan. Do not call tools.");
const planNote = handoffMessage("plan", `Your plan:\n${plan}`, []);
// Inside the loop:
const context = [planNote, ...(await session.view(history, turn, maskObservations({ keepLast: 8 })))];
// ... after query / execute / stop:
history = await session.remember(history, turn, [piCompact(), reflectOnErrors(3)]);
```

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
