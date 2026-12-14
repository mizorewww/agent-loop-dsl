---
id: research-philosophy
slug: /research-philosophy
title: Research philosophy
description: Write agent algorithms as executable pseudocode so a reader can see what varies across experiments.
---

# Write agent algorithms as executable pseudocode

A researcher says, **I want the agent to make a new plan on every turn.**

Read these two pieces of pseudocode and find the change.

```ts
const plan = await makePlan(history);

while (working) {
  history = await step(history, plan);
}
```

```ts
while (working) {
  const plan = await makePlan(history);
  history = await step(history, plan);
}
```

One line moved. A reader can see how the algorithm changed, where it spends another model call and how to try a third idea, such as replanning only after a test fails.

That is the readability we want. TypeScript already gives us variables, functions, loops and branches. The DSL supplies operations on models, tools and messages.

## Describe memory with data

A test prints a thousand lines. Line 287 explains the failure. Six tool calls later, can the model see that line? Can the agent retrieve it from history?

```ts
const context = await session.view(history, turn);
```

`context` holds what the model sees now. Mask old logs in this view and `history` still contains the original text.

```ts
history = await session.remember(history, turn);
```

`history` carries messages into the next turn. To see what survives a rolling summary, read its return value.

```ts
return [task, summary, ...recent];
```

Once a summary replaces the log, the influence of line 287 depends on what the summary captured. To put files back in view, place them directly in the sequence.

```ts
return [task, summary, ...files, ...recent];
```

## Read experimental conditions side by side

Keep the loop fixed. Vary what the model sees and what survives in history. All four conditions fit together.

```ts
const view = maskObservations({ keepLast: 5 });
const remember = rollingSummary;

const conditions = {
  baseline: agent({}),
  mask:     agent({ view }),
  summary:  agent({ remember }),
  both:     agent({ view, remember }),
};
```

Run `bun examples/context-study.ts`. Compare peak input and final history size for `baseline` and `mask`, then count the extra requests when summaries are enabled. This scripted experiment illustrates message flow. To measure cost and pass rate, let each condition solve the same tasks independently, count all model calls and use the same verifier.

## Leave the next researcher an easy edit

| Research question | Where to start |
| --- | --- |
| What if we change the context policy? | Put the conditions side by side with [`agent`](./guides/context-study) |
| What if we move planning into the loop? | Write the loop with [`start`](./changing-the-loop) and move the call |
| What belongs in the summary? | Rewrite the message list with [`compaction`](./guides/write-compaction) |

Try changing the algorithm when reviewing an abstraction. Can the reader point to the line to edit, predict what the next request will contain and identify the additional cost? If so, the code is doing the work of pseudocode in a paper.
