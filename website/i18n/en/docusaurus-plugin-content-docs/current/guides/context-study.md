---
id: context-study
slug: /guides/context-study
title: Read the loop through four experiments
description: Follow one tool result through a turn, then compare masking and rolling summaries independently.
---

A test command returns a thousand lines. One line identifies an error in `a.ts`. Six tool calls later, can the model still see that line? Does the agent still have the original text? Test those questions separately.

## Read one turn, then change one decision

Follow four variables through the [standard loop](https://github.com/mizorewww/agent-loop-dsl/blob/main/src/styles/standard.ts).

| Variable | Question | Code |
| --- | --- | --- |
| `history` | What survived the last turn? | Starts as `[session.task]` |
| `context` | What does the model see now? | `await session.view(history, turn)` |
| `reply` | What does the model request? | `await session.query(context)` |
| `results` | What did the tools return? | `await session.execute(reply, context, turn)` |

Tools receive the same input the model saw. The loop appends the reply and all results to the original `history`. If another turn is needed, `session.remember` returns the next history. On provider overflow, the loop skips execution and tries recovery with the same memory policy.

## Run the four conditions

Run [context-study.ts](https://github.com/mizorewww/agent-loop-dsl/blob/main/examples/context-study.ts) from the repository root. The model and tools are scripted and need no key.

```bash
bun examples/context-study.ts
```

Only these choices vary. All four conditions use the same task, tools, script and 32,768-token policy window.

```ts
import { agent, maskObservations } from "../src/dsl";
import { rollingSummary } from "./rolling-summary";

const view = maskObservations({ keepLast: 5 });
const remember = rollingSummary;

export const conditions = {
  baseline: agent({}),
  mask:     agent({ view }),
  summary:  agent({ remember }),
  both:     agent({ view, remember }),
};
```

| Condition | Log in a later request | Log in history |
| --- | --- | --- |
| `baseline` | Full text | Full text |
| `mask` | Placeholder once outside the five newest results | Full text |
| `summary` | Only what the summary captured once the log ages out | A summary replaces the older messages |
| `both` | Temporarily mask results that remain after summarization | A summary replaces older messages after reading the originals |

Compare `peakInput` and `finalHistory` for `baseline` versus `mask`, then `summary` versus `both`. They estimate peak message tokens in main requests and final retained message tokens respectively. Count temporary rewrites under `projections`, persistent rewrites under `compactions`, and extra model requests under `summaryCalls`.

The fake model does not enforce a provider limit, so baseline input can exceed the policy window. Scripted actions isolate message flow. For cost and pass rate, hold the model, tasks, sampling and budget fixed. Run each condition independently, include summary costs and grade with the same verifier. Once requests diverge, [replay](./record-and-replay) can make live calls.

## Can masking change when summaries run?

This script supplies no model usage. Both `summary` and `both` request two summaries. Even though `remember` reads unmasked history, `windowUsed` can use the reported usage of a request that went through `view`. Run `bun examples/trigger-study.ts` to toggle this input on a fixed trajectory and see where the conditions diverge. See [research philosophy](../research-philosophy).

## Where to make the next change

- To change input or memory, swap `view` or `remember`. The [rolling summary](./write-compaction) returns the new history directly.
- To decide whether masking saves a summary call, see the [hybrid policy](https://github.com/mizorewww/agent-loop-dsl/blob/main/examples/hybrid.ts). It stores masked results in history. On normal turns, it skips the summary if the masked estimate is at most 60% of the window. If the provider has reported overflow, it still tries to summarize an older prefix when one can be split off.
- To change which tools are offered, configure [`tools`](../codemode). To change sampling, order of execution, steering or stopping, [edit the loop](../changing-the-loop).

## When to write out the loop

Write the hypothesis in one sentence. If only model input or retained history changes, use `agent({ view, remember })` to compare conditions side by side. If the hypothesis says “once before starting”, “after this batch”, or “stop only when”, put that order or condition directly in the loop.

[Plan and execute](https://github.com/mizorewww/agent-loop-dsl/blob/main/src/styles/plan-execute.ts) puts these lines before the `for` loop. The agent plans once and reuses the plan on every turn. Moving the planning step inside the loop tests replanning on every turn and makes the additional model calls visible.

```ts
const plan = await session.ask(history, PLAN_PROMPT);
const view = [maskObservations({ keepLast: 8 }), showPlan(plan)];
```

[Steering](https://github.com/mizorewww/agent-loop-dsl/blob/main/examples/steering.ts) finishes the current tool batch before checking whether to stop. The second condition gives queued instructions a chance to reach the next turn.

```ts
if (toolCalls(reply).length === 0 && inbox.length === 0) {
  return { messages: history, turns: turn, reason: "completed" };
}
```

When reviewing an algorithm, find the lines that decide the next call, the information discarded and the extra work charged. Leave timestamps, logging and replay to the runtime.
