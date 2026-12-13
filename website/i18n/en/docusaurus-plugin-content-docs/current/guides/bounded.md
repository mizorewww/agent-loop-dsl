---
id: bounded
slug: /guides/bounded
title: Bound the Context with bounded()
description: Enforce a deterministic post-compaction token ceiling on any compaction step.
---

Define `const rewrite = bounded(piCompact(), { limit: 0.75 })` outside your `Program` loop, then run `history = await session.remember(history, turn, rewrite)` after a nonterminal turn and `session.recover(history, turn, rewrite)` on overflow. The `0.75` limit caps only the post-compaction output without changing when `piCompact()` triggers.

LLM-based compactions can occasionally fail to shrink context, re-attach large files that exceed small windows, or throw an API error. Wrap any `Rewrite` in `bounded()` to enforce a deterministic post-compaction ceiling:

```ts title="bounded-claude.ts"
import { agent, bounded, claudeCodeCompact } from "./src/dsl";

export default agent({
  remember: bounded(claudeCodeCompact({ maxFiles: 5 }), { limit: 0.6 }),
});
```

You can also wrap any built-in style's `remember` phase from the CLI without editing code:

```bash
dslh --style claude-code --bounded 0.6 --window 65536 --instruction task.md --cwd ./repo
```

## Choose a Fraction or Token `limit`

`limit` accepts two scales:

- **Window fraction (`limit <= 1`)**: Multiplied by `ctx.window`. For example, `{ limit: 0.6 }` at `--window 65536` caps compacted output at `39_321.6` tokens.
- **Explicit token count (`limit > 1`)**: Used directly as a token ceiling, such as `{ limit: 40_000 }`.

`bounded()` measures context size as `messageTokens(out) + overhead(input)`, where `overhead` is what the latest provider usage added beyond the messages (system prompt, tool declarations, and tokenizer differences). This matches the value `tokens()` will measure on the next turn.

## When `bounded()` Intervenes

`bounded(r, { limit })` never compacts on turns where `r` itself stayed idle. It checks the limit and runs its fallback only when the output exceeds `limit` **and** at least one of the following occurred:

- A `defineCompaction` inside `r` fired (even if it failed or found no valid cut point).
- `r` threw an error (other than `OutOfFuel` or an abort signal, which propagate immediately).
- The turn triggered overflow recovery (`ctx.overflow === true`).
- `r` contains no `defineCompaction` and returned a modified message array.

Because non-compaction steps (like `reflectOnErrors` in `plan-execute`) do not mark a compaction attempt, chaining them inside `remember` will not accidentally trigger the fallback on normal turns. When wrapping a `view` projection that should be checked on every turn (even before its inner count trigger fires), set `if (ctx.attempt) ctx.attempt.fired = true` as in the built-in [`swe-agent-bounded`](../styles#swe-agent-bounded) style.

## How the Default `keepNewest` Fallback Works

When `r`'s output exceeds `limit`, `bounded()` discards `r`'s oversized output and runs `keepNewest` against `r`'s **original input**:

1. It pins the run's original task (`ctx.task`, or the first user message) followed by a one-line marker: `[Earlier messages were dropped to keep the context within its bound.]`.
2. It appends the longest suffix of whole turns from the input (starting at a non-`toolResult` message so tool calls and results stay paired) that fits within `limit - overhead`.
3. If even the newest single turn is too large (for example, `bash` printed a 200 KB log), it keeps that newest turn and binary-searches the largest equal character cap across its `toolResult` messages that fits inside the budget. Keeping the truncated newest turn prevents the model from losing all memory of its last command and running the same command again.

For the exact conditions under which `size(bounded(r)(msgs)) <= limit` holds for arbitrary `r`, see [Theory](../theory#compaction-contracts-and-bounded).

## Provide a Custom `Fallback`

Pass `fallback` to customize how excess messages are dropped. The `budget` argument passed to `fallback` already has `overhead(input)` subtracted (`limit - overhead`):

```ts title="custom-fallback.ts"
import {
  agent, bounded, codexCompact, handoffMessage, tokens, type Fallback,
} from "./src/dsl";

const taskOnlyFallback: Fallback = (pinned, _rest, budget) => {
  const note = handoffMessage(
    "my-fallback-note",
    "[Context reset to the original task after oversized compaction.]",
    pinned,
  );
  const candidate = [...pinned, note];
  return tokens(candidate) <= budget ? candidate : pinned;
};

export default agent({
  remember: bounded(codexCompact(), {
    limit: 0.65,
    name: "codex-bounded",
    fallback: taskOnlyFallback,
  }),
});
```

## Read `bounded-fallback` Events

Whenever the fallback replaces `r`'s output, `bounded()` emits a `bounded-fallback` event to `events.jsonl` and updates `summary.json`:

```json title="events.jsonl (excerpt)"
{"t":41200,"event":"bounded-fallback","name":"bounded","phase":"remember","turn":14,"before":46810,"after":34920,"overhead":2150,"limit":39321.6,"window":65536,"exceeded":false}
```

- `contracts.boundedFallbacks`: Number of `remember` turns where the fallback ran.
- `contracts.boundedExceeded` (`exceeded: true`): Number of times even `[...pinned, note]` (or a custom fallback's output) exceeded `limit`.
- `contracts.postFractions`: Records `after / window` after `bounded()` finishes, replacing the inner compaction's pre-fallback fraction for that turn.
