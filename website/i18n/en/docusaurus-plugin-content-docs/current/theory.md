---
id: theory
slug: /theory
title: Measuring context
description: Choose a measure for model input, retained history or a split budget.
---

Three functions answer different questions about the same history.

| Research question | Expression | Basis |
| --- | --- | --- |
| How full is the model context? | `tokens(history)` | Latest valid reply usage plus later messages, or a message estimate without usage |
| How much content remains in history? | `messageTokens(history)` | Per-message estimates, roughly 3.5 characters per text token |
| How much recent work fits in a split? | `estimate(recent)` | Same scale as `splitByTokens`, roughly 4 characters per text token |

## One history, two triggers

Masking changes what the model receives. The provider reports usage for that request even if history retains the full text. Change just `when` to compare the two triggers.

```ts
// Estimate window use from the request
when: windowUsed(0.8)
```

```ts
// Count the retained messages themselves
when: (history, { window }) => messageTokens(history) > window * 0.8
```

To study the effect of different summaries on later decisions, you can also fix the schedule.

```ts
when: (_, { turn }) => turn % 10 === 0
```

## Read a compaction result

A [compaction event](./reference/cli-and-logs) reports context estimates in `before` and `after`. The `next` field adds estimated overhead from the previous request, including system instructions and tool declarations, to the rewritten message size. Compare it to the next threshold to estimate room for new work.

Use [`bounded`](./guides/bounded) as a separate condition to study how much space to leave after compaction. Measure cost and task success from model calls and [verifier results](./guides/harbor).
