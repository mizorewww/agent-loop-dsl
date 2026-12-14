---
id: research-philosophy
slug: /research-philosophy
title: Research philosophy
description: Trace one line of a test log through an agent and design an experiment that could prove your prediction wrong.
---

# Follow a hypothesis from code to evidence

A test prints a thousand lines. Line 287 explains the failure. Six tool calls later, can the model still see that line? If it cannot, could the agent bring it back on the next turn?

Each question deserves a line of code.

```ts
const context = await session.view(history, turn);
```

This line decides what the model sees now.

```ts
history = await session.remember(history, turn);
```

This line decides which messages survive. Mask a log only in `context` and a later request can retrieve the original from `history`. Store the masked message in `history` and recovering line 287 requires another source, perhaps reading a file or rerunning the test.

**A reader should be able to follow a piece of information through the loop and point to where it becomes visible, changes, disappears or costs something to recover.**

## Keep research decisions in the code

We write executable pseudocode in TypeScript. Readers can point to the line that makes a decision, then change it to test an idea.

What survives a [rolling summary](./guides/write-compaction)? Read the return value.

```ts
return [task, summary, ...recent];
```

When does [plan and execute](./changing-the-loop) make a plan? Look at where this line sits relative to the loop.

```ts
const plan = await session.ask(history, PLAN_PROMPT);
```

How does [steering](./changing-the-loop) change termination? Read the final check.

```ts
if (toolCalls(reply).length === 0 && inbox.length === 0) {
  return { messages: history, turns: turn, reason: "completed" };
}
```

Moving the planning step inside the loop changes one initial plan into a new plan on each turn. The edit shows both the hypothesis and the extra work it could cost. The runtime can handle protocol conversion, timestamps, accounting and recording. Whenever one of these details can affect a conclusion, a researcher needs a way to observe it.

## Give the experiment a chance to prove you wrong

Consider a plausible prediction. **If we mask old logs only in model requests and keep the original history, rolling summaries should fire on the same turns.**

Two of the [four conditions](./guides/context-study) are enough to check it.

```ts
const view = maskObservations({ keepLast: 5 });
const remember = rollingSummary;

const summary = agent({ remember });
const both = agent({ view, remember });
```

Fix the tool outputs and subsequent actions. One counterexample is enough. Find a turn where both agents retain the same log content before the check, yet only one triggers a summary.

Run this offline experiment from the repository root.

```sh
bun examples/trigger-study.ts
```

The window is 32,768 tokens and the threshold is 80%. The scripted model reports simulated usage based on the messages it received. Neither agent has compacted before the check on turn eight.

| Before the check on turn eight | Summary only | Mask and summarize |
| --- | ---: | ---: |
| Estimate for retained messages alone | 24,968 | 24,968 |
| Estimate used by the trigger | 26,510 | 20,312 |
| Above threshold | Yes | No |

The explanation lies in what we mean by usage. `messageTokens(history)` estimates the messages alone. The `tokens(history)` estimate used by `windowUsed(0.8)` can draw on the latest valid reply's reported usage. The corresponding request already passed through `view`. Masking can preserve the original text and still change when `remember` fires.

Remove the simulated usage and both conditions compact on turns 9 and 13. That control explains why the original offline example missed the difference. **Independently configurable choices can interact at runtime.**

## Decide which question you want to answer

The same code supports three different studies. Each calls for different evidence.

| Question | Design | What to report |
| --- | --- | --- |
| Which messages does masking change? | Fix the trajectory and compare a request with retained history on the same turn | Original text, placeholders and message sizes |
| Does masking change the timing of summaries? | Fix the trajectory and toggle simulated usage | First trigger, frequency and triggering estimate |
| Does masking reduce the cost of solving tasks? | Run independently on the same tasks and allow actions to diverge | Paired outcomes, cost of all requests, failures and missing results |

To isolate the effect of summary content on later decisions, schedule summaries on the same turns, fix the input prefix, budget and model, and vary only the summary prompt. To study the full policy, let the trigger fire naturally and allow the trajectories to diverge. These experiments answer different questions.

Before a benchmark run, write down the tasks, model, reasoning settings, tools, window, budget, repetitions and scoring rules. Report outcomes across all preselected tasks and separately count how many actually compacted. Selecting only tasks that triggered in one condition lets that condition influence the sample.

`completed` means the loop stopped. The verifier determines whether the task was solved. Include main requests, planning, summaries and retries when measuring cost. Distinguish the historical value of calls served by [replay](./guides/record-and-replay) from new spending.

## Leave the next researcher a useful starting point

Try three small edits as you read.

1. **Change where a message goes.** Move masking into the history rewrite and predict where line 287 could still be recovered.
2. **Move a model call.** Plan inside the loop and predict how requests, cost and behavior change.
3. **Name an observation that would overturn your prediction.** Identify the message, event or verifier outcome to inspect.

Put experimental conditions side by side when varying a policy. Write out the loop when changing order or termination. Keep an abstraction when it helps the next researcher make these edits and understand their consequences.

Start with [the plain loop](./intro) or run the [four context conditions](./guides/context-study). See [theory](./theory) for the limits of metering and replay.
