---
id: intro
slug: /intro
title: Introduction
description: Read and write coding-agent loops as plain TypeScript.
---

What happens between one model call and the next? In `agent-loop-dsl`, you can answer that by reading one TypeScript loop:

```ts title="my-loop.ts"
import { start, toolCalls, type Program } from "./src/dsl";

const main: Program = async (task, run) => {
  const session = start(task, run);
  let history = [session.task];

  for (let turn = 1; ; turn++) {
    const reply = await session.query(history);
    if (session.isOverflow(reply)) {
      const smaller = await session.recover(history, turn);
      if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
      history = smaller;
      continue;
    }

    const results = await session.execute(reply, history, turn);
    history = [...history, reply, ...results];
    if (toolCalls(reply).length === 0) {
      return { messages: history, turns: turn, reason: "completed" };
    }
  }
};

export default main;
```

Run it from the repository root:

```bash
bun src/cli.ts --program my-loop.ts --model glm-5.3-flash --instruction task.md --cwd ./repo --log runs/demo
```

On a normal turn, `query` gets a reply, `execute` runs its tool calls, and `history` grows by both. Even a final text-only reply passes through `execute` so that last turn is recorded. Stopping when `toolCalls(reply).length === 0` returns `"completed"`, which only means the model asked for no more tools—not that tests passed. Unlike mini-swe-agent, which ends on an explicit terminal submission, this loop stops on a reply with no tool calls.

If the provider reports that the input exceeded the context window, `recover` tries to shrink `history` and retry, or stops with `"context_overflow"`. When you do not need custom branches, `agent(spec)` is an optional shortcut for the default loop.

Our [research philosophy](./research-philosophy) follows one test log to see how temporary masking can change the timing of the next summary.

[Run four offline comparisons](./guides/context-study) to trace a single tool result through model input and retained history.

Next: run a task in [Quickstart](./quickstart), edit control flow or history in [Change the Loop](./changing-the-loop), compare the 11 [Built-in Styles](./styles), or read the [API Reference](./reference/agent-and-core).
