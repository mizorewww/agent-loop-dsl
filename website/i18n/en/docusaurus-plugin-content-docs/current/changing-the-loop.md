---
id: changing-the-loop
slug: /changing-the-loop
title: Change the Loop
description: Customize think, stop, and act roles, hold per-run state in closures, or write a complete multi-agent Program.
---

Beyond changing `view` and `remember`, you can replace individual roles in `agent()` (`think`, `act`, `stop`, `init`) or bypass `agent()` altogether and write a standalone `Program`:

```ts title="verify-before-done.ts"
import { agent, piCompact, toolCalls, user } from "./src/dsl";

export default agent(() => {
  let verified = false;
  return {
    remember: piCompact(),
    stop(t) {
      if (toolCalls(t.reply).length > 0) return false;
      if (verified) return true;
      verified = true;
      t.messages.push(
        user("Before finishing: run the tests once more and confirm they pass.", t.messages),
      );
      return false;
    },
  };
});
```

## Force Verification Before Stopping (`stop`)

By default, `agent()` stops as soon as the model replies without tool calls (`noToolCalls`). Passing a factory function `agent(() => ({ ... }))` allocates fresh closure variables on each run.

In `verify-before-done.ts` above:

1. While the model emits tool calls, `stop(t)` returns `false` and the loop continues as usual.
2. The first time the model replies with no tool calls, `verified` is `false`: `stop` flips `verified = true`, pushes a follow-up user instruction onto `t.messages`, and returns `false` so the loop runs `remember` and starts another turn.
3. Once the model runs the tests and replies again with no tool calls, `verified` is `true` and the loop exits with `reason: "completed"`.

## Replace How the Model Thinks (`think`)

`think` has type `(context: Messages, ctx: Ctx) => Promise<AssistantMessage>`. Its default implementation is `llm`, which makes one model call with `ctx.system` and the style's declared tools.

You can wrap `llm` to sample multiple candidate replies and pick one before acting:

```ts title="best-of-two.ts"
import { agent, llm, piCompact, toolCalls, type Think } from "./src/dsl";

const bestOfTwo: Think = async (context, ctx) => {
  const a = await llm(context, ctx);
  const b = await llm(context, ctx);
  // Prefer whichever candidate issues tool calls rather than stopping early
  return toolCalls(a).length >= toolCalls(b).length ? a : b;
};

export default agent({
  think: bestOfTwo,
  remember: piCompact(),
});
```

Both `llm` calls go through `ctx.io.llm`, so both are counted in `summary.json`, draw from the run's fuel, and replay deterministically.

## Run Tool Calls Sequentially (`act`)

`act` defaults to `runTools()`, which executes multiple tool calls in a single reply concurrently via `Promise.all` (unless a tool is local, like `codemode`, or declares `executionMode: "sequential"`). To force sequential execution on every turn, pass `parallel: false`:

```ts title="sequential-tools.ts"
import { agent, piCompact, runTools } from "./src/dsl";

export default agent({
  act: runTools({ parallel: false }),
  remember: piCompact(),
});
```

## Share State Across Roles (`init` and `view`)

Use a closure inside `agent(() => ...)` when an earlier phase computes state that a later phase reads. The built-in `plan-execute` style drafts a plan in `init` and pins it at the top of `view` on every turn:

```ts title="plan-first.ts"
import {
  agent, maskObservations, piCompact, plan, reflectOnErrors, showPlan,
} from "./src/dsl";

export default agent(() => {
  let currentPlan = "";
  return {
    init: plan((p) => { currentPlan = p; }),
    view: [maskObservations({ keepLast: 8 }), showPlan(() => currentPlan)],
    remember: [piCompact(), reflectOnErrors(3)],
  };
});
```

## Write a Whole `Program` (Sub-agent Delegation)

`agent()` is a convenience builder that returns a `Program`:

```ts
type Program = (task: string, run: Run) => Promise<Result>;
```

When a single loop is too rigid, write a `Program` directly. Because built-in `styles` are also `Program`s, a parent program can invoke `styles.pi` (or any custom style) as a sub-agent, pass it the same `run` object so all calls share one fuel budget and replay log, discard the sub-agent's bulky intermediate trace, and finish with `loop()` as an ordinary library function:

```ts title="plan-and-delegate.ts"
import {
  askInContext, direct, handoffMessage, llm, loop, maskObservations,
  noToolCalls, piCompact, runTools, styles, user,
  type Ctx, type Program,
} from "./src/dsl";

export const planAndDelegate: Program = async (task, run) => {
  const ctx: Ctx = {
    io: run.io,
    tools: run.tools ?? direct,
    system: "You are an autonomous coding agent.",
    window: run.window ?? 65_536,
    turn: 0,
    signal: run.signal,
  };

  const rawPlan = await askInContext(
    [user(task)],
    "Write a numbered plan with at most 3 steps. Do not call tools.",
    ctx,
  );
  const steps = rawPlan
    .split("\n")
    .filter((line) => /^\s*\d+[.)]/.test(line))
    .slice(0, 3);

  let notes = "";
  for (const step of steps) {
    const subPrompt = `${task}\n\nOverall plan:\n${rawPlan}\n\nExecute ONLY this step: ${step}\nNotes so far:\n${notes}`;
    const sub = await styles.pi!(subPrompt, run);
    const lastReply = sub.messages.findLast((m) => m.role === "assistant");
    const summary = lastReply ? JSON.stringify(lastReply.content).slice(0, 200) : "(no reply)";
    notes += `\n- ${step} -> ${summary}`;
  }

  const finalMessages = [
    user(task),
    handoffMessage("delegation-notes", `Completed by sub-agents:${notes}\nVerify and finish.`, []),
  ];
  return loop(
    {
      view: maskObservations({ keepLast: 5 }),
      think: llm,
      act: runTools(),
      stop: noToolCalls,
      remember: piCompact(),
    },
    finalMessages,
    ctx,
  );
};

export default planAndDelegate;
```

Run it with `dslh --program plan-and-delegate.ts --instruction task.md --cwd ./repo`.
