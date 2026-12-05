---
id: styles
slug: /styles
title: Built-in Styles
description: Comparison table and exact specifications for all nine built-in coding-agent styles.
---

`agent-loop-dsl` ships nine built-in harness styles in `src/styles/` (`styles` in `src/dsl.ts`). Every style shares the same `CODING_AGENT` system prompt and four coding tools (`bash`, `read`, `edit`, `write`), varying only its loop roles, compaction step, or tool exposure.

| Style | Phase & Tools | Trigger | What Is Kept | LLM Calls per Compaction |
| :--- | :--- | :--- | :--- | :--- |
| [`pi`](#pi) | `remember`, `direct` | `tokens > window - min(16384, window / 4)` | Incremental `compactionSummary` + read/modified file lists + newest `~min(20000, (window - reserve) / 2)` tokens | 1 (2 if split turn) |
| [`codex`](#codex) | `remember`, `direct` | `tokens > 0.9 * window` | Real `user` messages (`<= 20000` tokens) + prefixed handoff summary | 1 |
| [`claude-code`](#claude-code) | `remember`, `direct` | `tokens > window - min(33000, window / 4)` | 9-section `<summary>` + current disk contents of up to 5 recent files (`<= 20000` chars each) | 1 (+ up to 5 `io.readFile`) |
| [`swe-agent`](#swe-agent) | `view`, `direct` | `> 5` `toolResult` messages | Full transcript in memory; `view` masks all but the last 5 tool outputs with 1-line stubs | 0 |
| [`swe-agent-bounded`](#swe-agent-bounded) | `view`, `direct` | Every `view` turn; fallback past `0.9 * window` | Full transcript in memory; masked `view` capped at `0.9 * window` via `bounded()` | 0 |
| [`gemini-cli`](#gemini-cli) | `remember`, `direct` | `tokens > 0.5 * window` | Self-verified `<state_snapshot>` XML of oldest 70% + newest 30% of messages | 2 (1 on overflow fallback) |
| [`plan-execute`](#plan-execute) | `init` + `view` + `remember`, `direct` | Plan at turn 0; mask `> 8` outputs; `pi` trigger; `>= 3` tool errors | Pinned plan + last 8 tool outputs in `view`; `piCompact` + error-streak nudge in `remember` | 1 at `init`; `pi` on compact |
| [`pi-codemode`](#pi-codemode) | `remember`, `codemode` (`only`) | Same as `pi` | Same as `pi`; model calls tools exclusively via QuickJS scripts | 1 (2 if split turn) |
| [`swe-agent-codemode`](#swe-agent-codemode) | `view`, `codemode` (`only`) | `> 5` script `toolResult` messages | Same as `swe-agent`; model calls tools exclusively via QuickJS scripts | 0 |

## `pi`

```ts title="src/styles/pi.ts"
import { agent, piCompact } from "./src/dsl";

export default agent({ remember: piCompact() });
```

- **Trigger**: `shouldCompact(tokens(msgs), ctx.window, settings)`, which fires when `tokens(msgs) > window - reserve`. `reserve` defaults to `min(16_384, window / 4)`.
- **What is kept**: Finds a valid cut point keeping roughly `keepRecent` newest tokens (`min(20_000, (window - reserve) / 2)` by default, never splitting a tool call from its result). Summarizes everything older into a `compactionSummary` message, incrementally updating any prior `compactionSummary`, summarizing split-turn prefixes separately when a single turn spans the cut point, and carrying forward `<read-files>` and `<modified-files>` lists.
- **Options**: `piCompact({ reserve?: number, keepRecent?: number })`.
- **Source**: Uses `@earendil-works/pi-coding-agent`'s native `shouldCompact`, `findCutPoint`, and `compact()` routed through `summarizerStream(ctx)`.

## `codex`

```ts title="src/styles/codex.ts"
import { agent, codexCompact } from "./src/dsl";

export default agent({ remember: codexCompact({ threshold: 0.9 }) });
```

- **Trigger**: `tokens(msgs) > threshold * ctx.window` (`0.9 * window` by default).
- **What is kept**: Filters `msgs` for real `role === "user"` messages (up to `userBudget = 20_000` newest tokens via `keepLastTokens`), asks the model in-context (`askInContext`) for a handoff summary, and replaces all assistant/tool turns with `[...realUserMessages, handoffMessage("codex-summary", ...)]`.
- **Options**: `codexCompact({ threshold?: number, userBudget?: number, maxTokens?: number })`.
- **Source**: Follows `openai/codex` (`codex-rs/core/templates/compact/*.md`) checkpoint compaction and handoff prefix prompts.

## `claude-code`

```ts title="src/styles/claude-code.ts"
import { agent, claudeCodeCompact } from "./src/dsl";

export default agent({ remember: claudeCodeCompact({ maxFiles: 5 }) });
```

- **Trigger**: `tokens(msgs) > window - Math.min(33_000, window / 4)`.
- **What is kept**: Requests an in-context summary structured as `<analysis>` (discarded) followed by a 9-section `<summary>` (Primary Request, Key Technical Concepts, Files and Code Sections, Errors and Fixes, Problem Solving, All User Messages, Pending Tasks, Current Work, Optional Next Step). Then calls `ctx.io.readFile(path)` for up to `maxFiles` most recently read/edited/written files and appends up to `fileChars` characters of their current disk contents as `claude-code-file` messages.
- **Options**: `claudeCodeCompact({ maxFiles?: number, fileChars?: number, maxTokens?: number })` (defaults: `maxFiles = 5`, `fileChars = 20_000`).
- **Source**: Condensed from Claude Code's `/compact` prompt and post-compaction active-file restoration.

## `swe-agent`

```ts title="src/styles/swe-agent.ts"
import { agent, maskObservations } from "./src/dsl";

export default agent({ view: maskObservations({ keepLast: 5 }) });
```

- **Trigger**: Number of `toolResult` messages exceeds `keepFirst + keepLast` (`5` by default). Placed in `view`, so stored history is never mutated.
- **What is kept**: Every user message, every assistant thought and tool call, the first `keepFirst` (`0`) tool outputs, and the last `keepLast` (`5`) tool outputs. Older `toolResult` messages are replaced in `view` with `Old environment output: (N lines omitted)`.
- **Options**: `maskObservations({ keepLast?: number, keepFirst?: number })`.
- **Source**: Models SWE-agent's `LastNObservations` (`last_n_observations`) history processor.

## `swe-agent-bounded`

```ts title="src/styles/swe-agent-bounded.ts"
import { agent, bounded, maskObservations, type Rewrite } from "./src/dsl";

const mask = maskObservations({ keepLast: 5 });

const maskEveryTurn: Rewrite = (msgs, ctx) => {
  if (ctx.attempt) ctx.attempt.fired = true;
  return mask(msgs, ctx);
};

export default agent({ view: bounded(maskEveryTurn, { limit: 0.9 }) });
```

- **Trigger**: Masks tool outputs older than the last 5 (`> 5` `toolResult`s), and marks `ctx.attempt.fired = true` on every turn so `bounded()` enforces `<= 0.9 * window` even when 5 or fewer huge tool outputs already exceed the window.
- **What is kept**: Full transcript untouched in memory; `view` shows the masked projection when within `0.9 * window`, or `keepNewest`'s suffix of recent turns (cutting single oversized outputs if needed) when over `0.9 * window`.
- **Source**: Window-bounded variant of [`swe-agent`](#swe-agent) after 5 large outputs alone reached `107K` tokens at a `64K` window.

## `gemini-cli`

```ts title="src/styles/gemini-cli.ts"
import { agent, geminiCompact } from "./src/dsl";

export default agent({ remember: geminiCompact({ threshold: 0.5, preserve: 0.3 }) });
```

- **Trigger**: `tokens(msgs) > threshold * ctx.window` (`0.5 * window` by default).
- **What is kept**: Splits history at a valid cut point so the newest `preserve` (`30%`) of estimated message tokens stay verbatim, and compresses the oldest `70%` into `<state_snapshot>` XML (`<overall_goal>`, `<active_constraints>`, `<key_knowledge>`, `<artifact_trail>`, `<file_system_state>`, `<recent_actions>`, `<task_state>`) using two in-context passes: pass 1 drafts the snapshot, and pass 2 critiques and refines it (falling back to single-pass out-of-band `summarize` on context overflow).
- **Options**: `geminiCompact({ threshold?: number, preserve?: number, maxTokens?: number })`.
- **Source**: Condensed from `gemini-cli`'s chat compression service and two-pass verification flow.

## `plan-execute`

```ts title="src/styles/plan-execute.ts"
import {
  agent, maskObservations, piCompact, plan, reflectOnErrors, showPlan,
} from "./src/dsl";

export default agent(() => {
  let current = "";
  return {
    init: plan((p) => (current = p)),
    view: [maskObservations({ keepLast: 8 }), showPlan(() => current)],
    remember: [piCompact(), reflectOnErrors(3)],
  };
});
```

- **Trigger**: `init` runs once before turn 1; `view` masks when `> 8` tool outputs exist and prepends the plan on every turn; `remember` compacts at `piCompact`'s trigger and appends a reflection nudge whenever 3 consecutive `toolResult` messages have `isError: true`.
- **What is kept**: Pinned initial plan + masked view on every turn, `piCompact` incremental summaries on window pressure, and error-streak recovery nudges.
- **Source**: Combines plan-and-solve prompting, observation masking, `pi` compaction, and Reflexion-style error nudges from built-in steps.

## `pi-codemode`

```ts title="src/styles/pi-codemode.ts"
import { agent, codemode, piCompact } from "./src/dsl";

export default agent({ tools: codemode({ mode: "only" }), remember: piCompact() });
```

- **Trigger**: Same as [`pi`](#pi) (`tokens(msgs) > window - min(16_384, window / 4)`).
- **What is kept**: Incremental `compactionSummary` + file lists + newest `~keepRecent` tokens, while declaring only `codemode` (`mode: "only"`) so all `bash`, `read`, `edit`, and `write` calls run inside QuickJS scripts.
- **Source**: Combines `pi`'s native compaction with `@earendil-works/pi-codemode`. See [Use Code Mode](./codemode).

## `swe-agent-codemode`

```ts title="src/styles/swe-agent-codemode.ts"
import { agent, codemode, maskObservations } from "./src/dsl";

export default agent({ tools: codemode({ mode: "only" }), view: maskObservations({ keepLast: 5 }) });
```

- **Trigger**: Number of `codemode` `toolResult` messages exceeds `5` (`view` phase).
- **What is kept**: Full transcript in memory; `view` keeps the last 5 script outputs intact and masks older script outputs with 1-line stubs, while exposing tools exclusively via QuickJS scripts (`mode: "only"`).
- **Source**: Combines SWE-agent's `LastNObservations` masking with `@earendil-works/pi-codemode`. See [Use Code Mode](./codemode).

## Baseline Step: `truncate`

Although not registered as a CLI `--style` name, `src/dsl.ts` also exports `truncate()` as a zero-LLM destructive baseline for custom styles and ablations:

```ts title="truncate-style.ts"
import { agent, truncate } from "./src/dsl";

export default agent({ remember: truncate({ threshold: 0.8, target: 0.5 }) });
```

Past `threshold * window` (`0.8` by default), `truncate` keeps the first `user` task message, inserts `[Earlier messages were dropped to save context.]`, and retains the newest `target * window` (`0.5`) tokens cut at a valid `splitByTokens` boundary.
