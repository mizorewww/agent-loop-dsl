---
id: write-compaction
slug: /guides/write-compaction
title: Write Your Own Compaction
description: Build a custom compaction step with defineCompaction, token triggers, LLM summaries, and runtime contracts.
---

Define `const rewrite = rollingSummary()` outside your `Program` loop, then run `history = await session.remember(history, turn, rewrite)` after a nonterminal turn and `session.recover(history, turn, rewrite)` on overflow. It plugs in like any other `Rewrite` and can be wrapped with `bounded` if needed.

Use `defineCompaction` to turn a message-rewriting function into a named compaction step with a trigger, automatic overflow activation, event logging, and runtime contract checks:

```ts title="rolling-summary.ts"
import {
  agent, askInContext, defineCompaction, handoffMessage, pastWindow, splitByTokens,
} from "./src/dsl";

export const rollingSummary = ({ threshold = 0.8, keepTokens = 16_000 } = {}) =>
  defineCompaction({
    name: "rolling-summary",
    ...pastWindow(threshold),
    async rewrite(msgs, ctx) {
      const [older, recent] = splitByTokens(msgs, keepTokens);
      if (older.length === 0) return msgs;
      const summary = await askInContext(
        older,
        "Summarize completed work, modified files, and remaining steps.",
        ctx,
        { maxTokens: 2_000 },
      );
      return [handoffMessage("rolling-summary", summary, msgs), ...recent];
    },
  });

export default agent({ remember: rollingSummary() });
```

## Start from a Plain `Rewrite`

At the lowest level, a compaction is any function matching `Rewrite`:

```ts
type Rewrite = (msgs: Messages, ctx: Ctx) => Messages | Promise<Messages>;
```

Here is the smallest working compaction without an LLM call. Once the transcript exceeds 30 messages, it keeps the original user task and the newest 12_000 tokens of history:

```ts title="drop-oldest.ts"
import { agent, handoffMessage, splitByTokens, type Rewrite } from "./src/dsl";

const dropOldest: Rewrite = (msgs) => {
  if (msgs.length <= 30) return msgs;
  const [task, ...rest] = msgs;
  const [dropped, kept] = splitByTokens(rest, 12_000);
  if (dropped.length === 0) return msgs;
  return [
    ...(task ? [task] : []),
    handoffMessage("drop-note", "[Older turns dropped.]", msgs),
    ...kept,
  ];
};

export default agent({ remember: dropOldest });
```

Always split conversations with `splitByTokens` or `cutPoint` instead of slicing at an arbitrary index. Slicing mid-turn can orphan a `toolResult` message from the `assistant` message that issued its `toolCall`, which model APIs reject.

## Wrap with `defineCompaction` and a Trigger

Wrapping your function in `defineCompaction` gives it three behaviors automatically:

1. It runs `rewrite` when `when(msgs, ctx)` returns `true`, **or** when `loop()` catches a real context-window overflow during `remember` (`ctx.overflow === true`).
2. Whenever `rewrite` returns a new array, it emits a `compaction` event with `before`, `after`, and `next` token counts.
3. If `rewrite` throws a runtime error (such as a failed summary call), it logs the `error` on the `compaction` event and returns `msgs` unchanged so the run can continue (`OutOfFuel` and `AbortSignal` still propagate).

For token-based thresholds, spread `pastWindow(fraction)`. It sets both `when` (`tokens(msgs) > fraction * ctx.window`) and `trigger` (`fraction * ctx.window`):

```ts
import { defineCompaction, pastWindow } from "./src/dsl";

const myCompact = defineCompaction({
  name: "my-compact",
  ...pastWindow(0.75), // fires past 75% of ctx.window
  rewrite(msgs, ctx) {
    // ...
    return msgs;
  },
});
```

For count-based triggers (such as masking after `N` tool outputs), set `when` alone and omit `trigger`:

```ts
import { defineCompaction } from "./src/dsl";

export const afterTwentyMessages = defineCompaction({
  name: "msg-cap",
  when: (msgs) => msgs.length > 20,
  rewrite(msgs) {
    return msgs;
  },
});
```

## Summarize Older Turns with an LLM

`src/lib/compaction.ts` provides two summarization helpers that route through `ctx.io.llm` (so summary calls consume fuel, respect `--thinking`, and record into replay logs):

- **`askInContext(msgs, prompt, ctx, { system?, maxTokens? })`**: Appends `prompt` as a user message at the end of `msgs` with tool declarations present (`toolChoice: "none"`). Keeping the exact message prefix lets the provider hit its prompt cache. If `ctx.overflow` is set, if the request overflows, or if the reply contains no text, `askInContext` automatically falls back to `summarize`.
- **`summarize(msgs, instructions, ctx, { maxTokens? })`**: Serializes `msgs` into `<conversation>...</conversation>` and sends a standalone request with a summarizer system prompt and no tools (`cacheRetention: "none"`).

Pass `maxTokens` to cap the visible summary length (estimated at 3.5 characters per token). When reasoning is active (`--thinking` other than `off`), the helper automatically requests `maxTokens + 32_768` output tokens from the provider so thinking tokens do not exhaust the budget before the visible summary is written.

Use `handoffMessage(kind, text, msgs)` to insert the summary into the returned array:

```ts
import { handoffMessage, splitByTokens, summarize, type Rewrite } from "./src/dsl";

export const outOfBandSummary: Rewrite = async (msgs, ctx) => {
  const [older, recent] = splitByTokens(msgs, 12_000);
  if (older.length === 0) return msgs;
  const summary = await summarize(older, "List key findings and edited files.", ctx, {
    maxTokens: 1_500,
  });
  return [handoffMessage("my-summary", summary, msgs), ...recent];
};
```

`handoffMessage` stamps its timestamp deterministically after `msgs` (`stampAfter(msgs)`), preventing earlier provider usage numbers from mis-anchoring token estimates on subsequent turns and keeping replay deterministic.

## Inspect Compaction Contracts in the Logs

Every time a `defineCompaction` step fires, it checks two postconditions and emits a `compaction-violation` event if either fails:

- **`no-shrink`**: `messageTokens(after) >= messageTokens(before)`. The compaction ran, failed, or found no cut point, leaving the messages at least as large as before.
- **`thrash`**: `messageTokens(after) + overhead(before) >= trigger - margin * ctx.window` (where `margin` defaults to `THRASH_MARGIN = 0.05`, or 5% of `ctx.window`, checked whenever `trigger` is defined). The compacted context is still within `margin` of the trigger, so compaction will likely fire again on the very next turn.

Contracts are observational: they never throw or alter `rewrite`'s return value. After a run with `--log runs/test`, inspect `events.jsonl` and `summary.json`:

```json title="events.jsonl (excerpt)"
{"t":18420,"event":"compaction","type":"compaction","name":"rolling-summary","phase":"remember","turn":9,"before":54120,"after":18450,"next":20310,"window":65536,"msgsBefore":28,"msgsAfter":9}
```

If your compaction can produce unbounded output (for example, re-reading large files or using an uncapped summary), wrap it with [`bounded()`](./bounded) to enforce a hard token ceiling.
