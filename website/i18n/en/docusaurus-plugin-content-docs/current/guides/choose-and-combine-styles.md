---
id: choose-and-combine-styles
slug: /guides/choose-and-combine-styles
title: Choose and Combine Styles
description: Pick a built-in style, understand CLI overrides, and combine projection and compaction in one explicit TypeScript Program.
---

Run any built-in style directly from the CLI (`--model` is required):

```bash
dslh --style codex --model anthropic/claude-sonnet-4-5 --instruction task.md --cwd ./repo --window 65536 --log runs/codex
```

Quick guide to the eleven built-in styles (see [Built-in Styles](../styles) for exact thresholds):

- **Baselines**: `none` (zero-compaction control), `truncate` (zero-LLM truncation past 80% down to ~50%).
- **Summary compaction**: `pi` (general default, incremental summary + newest ~20K), `codex` (user messages + handoff past 90%), `claude-code` (9-section summary + re-reads up to 5 recent files), `gemini-cli` (two-pass XML snapshot past 50%).
- **View masking**: `swe-agent` (masks all but the last 5 tool outputs; models SWE-agent's `LastNObservations`, not `mini-swe-agent`), `swe-agent-bounded` (adds a per-turn `0.9 * window` cap).
- **Composite & scripts**: `plan-execute` (initial plan + masking + `piCompact` + error nudges), `pi-codemode` / `swe-agent-codemode` (batch tool calls in QuickJS scripts).

## Combine Masking and Compaction in One Explicit `Program`

To combine steps, write an explicit `Program`: project a read-only per-turn `context` with `session.view`, and rewrite `history` via `session.remember` and `session.recover` (both accept a single `Rewrite` or a left-to-right `Rewrite[]`):

```ts title="hybrid-style.ts"
import {
  codexCompact, maskObservations, reflectOnErrors, start, toolCalls, type Program,
} from "./src/dsl";

const mask = maskObservations({ keepLast: 6 });
const afterTurn = [
  codexCompact({ threshold: 0.85, maxTokens: 4_000 }),
  reflectOnErrors(3),
];

const main: Program = async (task, run) => {
  const session = start(task, run, { window: 65_536, view: mask, remember: afterTurn });
  let history = [session.task];

  for (let turn = 1; ; turn++) {
    const context = await session.view(history, turn);
    const reply = await session.query(context);
    if (session.isOverflow(reply)) {
      const smaller = await session.recover(history, turn);
      if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
      history = smaller;
      continue;
    }

    const results = await session.execute(reply, context, turn);
    history = [...history, reply, ...results];
    if (toolCalls(reply).length === 0) {
      return { messages: history, turns: turn, reason: "completed" };
    }
    history = await session.remember(history, turn);
  }
};

export default main;
```

- **Projection vs assignment**: `context` is used only for this turn's `query` and `execute`, leaving `history` untouched; `history` changes only when appending after `execute`, replacing after `recover`, or replacing after `remember`.
- **Turns & stopping**: `query` does not commit a turn; `execute` emits one turn (even on text-only replies) and resets the consecutive overflow streak (at most `2` retries). `toolCalls(reply).length === 0` means only that the model stopped calling tools, not that the task is verified.
- **Initial planning**: To draft a plan before the loop as in `plan-execute`, call `const plan = await session.ask(history, prompt)` (no tool use) and prepend `handoffMessage("plan", ...)` to `context`.

## Override Semantics and Optional Shortcut

- **`start` overrides**: CLI `--window` (`run.window`) and `--tools` (`run.tools`) override `options.window` and `options.tools` passed to `start(task, run, options)`.
- **`remember` / `recover` overrides**: Both automatically wrap your rewrite (or the default identity rewrite) with CLI `--bounded` (`run.remember`), so even `none` can trim on overflow when `--bounded` is set.
- **Optional shortcut**: For a standard single loop without custom branching, `agent({ window: 65_536, view: mask, remember: afterTurn })` is an optional shortcut with the same override behavior; use an explicit `Program` when you need custom control flow or local state.

Run your file with `--program` (see [Quickstart](../quickstart) for standalone `program(dsl)` factory files outside the repo root):

```bash
dslh --program hybrid-style.ts --window 65536 --model anthropic/claude-sonnet-4-5 --instruction task.md --cwd ./repo
```
