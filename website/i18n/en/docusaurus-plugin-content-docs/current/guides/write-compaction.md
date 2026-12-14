---
id: write-compaction
slug: /guides/write-compaction
title: Write Your Own Compaction
description: Write a rolling summary with compaction, choose when to trigger it and what to keep, and check overflow recovery and logs.
---

Start with two questions. **When should the policy run?** Set `when`. **Which messages should survive?** Return those messages from `rewrite`.

This [rolling summary example](https://github.com/mizorewww/agent-loop-dsl/blob/main/examples/rolling-summary.ts) runs above 80% of the window. It keeps the original task and roughly 16,000 tokens of recent work, replacing the messages in between with a summary. Save this version at the repository root.

```ts title="rolling-summary.ts"
import { agent, compaction, splitByTokens, windowUsed } from "./src/dsl";

const PROMPT = "Update the previous summary. Keep user constraints, decisions, changed files, failing tests and next steps.";

export const rollingSummary = compaction({
  name: "rolling-summary",
  when: windowUsed(0.8),

  async rewrite(history, { summarize }) {
    const [task, ...work] = history;
    const [older, recent] = splitByTokens(work, 16_000);
    if (!task || !older.length) return history;

    const summary = await summarize([task, ...older], { prompt: PROMPT, maxTokens: 2_000 });
    return [task, summary, ...recent];
  },
});

export default agent({ remember: rollingSummary });
```

```text
Before   original task │ previous summary and older work │ recent work
After    original task │ updated summary                 │ recent work
```

This loop keeps the task first. `splitByTokens` chooses a cut that keeps tool calls with their results. If there is nothing to replace, returning the original array saves a model call. `summarize` returns a message ready for the history. It derives a deterministic timestamp from the old history so replay does not rely on usage from a stale reply.

## Use the policy in a loop

The example's `agent({ remember: rollingSummary })` handles normal turns and overflow. In a loop written with `start`, use `const session = start(task, run, { remember: rollingSummary })`. This binds the policy for both normal turns and recovery.

- **Normal turns** Run `history = await session.remember(history, turn)` after appending the reply and results and deciding to continue.
- **Context overflow** Take the branch below before executing tools. `recover` bypasses `when`. It returns `undefined` when the messages fail to shrink or the loop has already retried twice in a row.

```ts
if (session.isOverflow(reply)) {
  const smaller = await session.recover(history, turn);
  if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
  history = smaller;
  continue;
}
```

To change only the current request, build a temporary context with `session.view(history, turn, policy)` before `query`. Pass it to both `query` and `execute`, then append results to the original `history`. See the [SWE-agent example](https://github.com/mizorewww/agent-loop-dsl/blob/main/src/styles/swe-agent.ts).

## Change the condition independently

Keep the `rewrite` function and change only `when`. For either reserve example import `remainingTokensBelow` from `./src/dsl`.

| Condition | Fires when |
| --- | --- |
| `windowUsed(0.8)` | Estimated usage exceeds 80% of the window |
| `remainingTokensBelow(16_384)` | Fewer than 16,384 tokens remain |
| `remainingTokensBelow(w => Math.min(16_384, w / 4))` | Free space falls below a reserve scaled to window size `w` |
| `(history) => history.length > 20` | History contains more than 20 messages |

With a 262,144-token window and 16,384 tokens reserved, a check at 245,760 tokens stays idle. A check at 245,761 fires.

Both token helpers supply a threshold for the `thrash` check. Plain predicates enable only `no-shrink` by default. An explicit `trigger` overrides the diagnostic threshold. The `when` predicate still controls execution. The older `...pastWindow(0.8)` syntax still works.

## Choose how to request a summary

The example takes `summarize` from the second argument of `rewrite`. It requests a summary in context by default. Choose `mode: "standalone"` to use a separate request. Use `note(text)` for a message without a model call. The result of `await readFile(path, { maxChars: 2_000 })` includes the file path and may be `undefined` when unreadable.

For XML parsing, custom requests or message formats, use `defineCompaction` to receive the full `Ctx`. Both standalone functions below return strings. Model calls use fuel and support recording and replay.

- **`askInContext(msgs, prompt, ctx, { system?, maxTokens? })`** appends `prompt` to `msgs`, keeps tool declarations, and sets `toolChoice` to `"none"` to allow reuse of the provider's prompt-cache prefix. If already in overflow (`ctx.overflow`), if the request itself overflows, or if the model returns no text, it automatically falls back to `summarize`.
- **`summarize(msgs, instructions, ctx, { maxTokens? })`** serializes `msgs` into plain `<conversation>...</conversation>` text and makes a tool-free request with a standalone summary system prompt and `cacheRetention` set to `"none"`.

`maxTokens` caps the visible summary at roughly 3.5 characters per token. For a reasoning model with thinking enabled, the helpers request 32,768 extra tokens for reasoning, subject to the model's output limit. If a summary or the files you read back are still too large, use [`bounded()`](./bounded) for fallback truncation.

## Check the results in the logs

When a rewrite returns a new array, `defineCompaction` records a `compaction` event. On an ordinary rewrite failure it logs the error and keeps the original history. Cancellation and `OutOfFuel` propagate.

Every attempt is checked, even if the rewrite failed or returned the original array. Either of the following findings emits a `compaction-violation` event.

- **`no-shrink`** fires when `messageTokens(after) >= messageTokens(before)`, meaning compaction failed, found no cut point, or did not reduce token size.
- **`thrash`** fires when `messageTokens(after) + overhead(before) >= trigger - margin * ctx.window` (default `margin = THRASH_MARGIN = 0.05`). It runs only when a diagnostic threshold is present from `windowUsed`, `remainingTokensBelow`, `pastWindow`, or an explicit `trigger`, flagging compacted histories that still sit right against the trigger line and risk re-triggering on the next turn.

Contract checks are observational only and never intercept or modify what `rewrite` returns. Run with `--log runs/test` to inspect compaction and violation records in `events.jsonl` and `summary.json`.

```json title="events.jsonl (excerpt)"
{"t":18420,"event":"compaction","type":"compaction","name":"rolling-summary","phase":"remember","turn":9,"before":54120,"after":18450,"next":20310,"window":65536,"msgsBefore":28,"msgsAfter":9}
```
