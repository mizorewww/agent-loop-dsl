---
id: styles
slug: /styles
title: Built-in Styles
description: Compact lookup table, recipe differences, and exact thresholds for all eleven built-in coding-agent styles.
---

The 11 styles in `src/styles/` share a base prompt (`CODING_AGENT`). By default the model sees `bash`, `read`, `edit` and `write`. Code mode adds instructions and changes which tools the model can call directly. A reply without tool calls ends the loop with `"completed"`. Task verification requires a separate check.

See [Choose and Combine Styles](./guides/choose-and-combine-styles) for a complete loop. Each section shows the implementation with imports omitted.

| Style | Where It Acts & Tools | Trigger | What Is Kept | LLM Calls / Compact |
| :--- | :--- | :--- | :--- | :--- |
| [`none`](#none) | None (`recover` on overflow), `direct` | None (`--bounded` on overflow) | Full transcript untouched | 0 |
| [`truncate`](#truncate) | `remember`, `direct` | `tokens > 0.8 * window` | First `user` task + marker + newest `~0.5 * window` tokens | 0 |
| [`pi`](#pi) | `remember`, `direct` | `tokens > window - min(16384, window / 4)` | Incremental `compactionSummary` + file lists + newest `~min(20000, (window - reserve) / 2)` tokens | 1 (2 if split turn) |
| [`codex`](#codex) | `remember`, `direct` | `tokens > 0.9 * window` | Real `user` messages (`<= 20000` tokens) + handoff summary | 1 |
| [`claude-code`](#claude-code) | `remember`, `direct` | `tokens > window - min(33000, window / 4)` | 9-section `<summary>` + up to 5 recent files from disk (`<= 20000` chars each) | 1 (+ `<= 5` `readFile`) |
| [`swe-agent`](#swe-agent) | `view`, `direct` | `> 5` `toolResult`s | Full `history` intact; `view` masks all but last 5 tool outputs | 0 |
| [`swe-agent-bounded`](#swe-agent-bounded) | `view`, `direct` | Every `view`; fallback past `0.9 * window` | Full `history` intact; `bounded()` checks the masked view | 0 |
| [`gemini-cli`](#gemini-cli) | `remember`, `direct` | `tokens > 0.5 * window` | Two-pass `<state_snapshot>` XML of oldest 70% + newest 30% verbatim | 2 (1 on overflow) |
| [`plan-execute`](#plan-execute) | `ask` + `view` + `remember`, `direct` | Initial plan; `> 8` outputs; `pi` trigger; `>= 3` errors | Pinned plan + last 8 outputs in `view`; `piCompact` + error nudge in `remember` | 1 plan; `pi` compact |
| [`pi-codemode`](#pi-codemode) | `remember`, `codemode` (`only`) | Same as `pi` | Same as `pi`; tools called only via QuickJS scripts | 1 (2 if split turn) |
| [`swe-agent-codemode`](#swe-agent-codemode) | `view`, `codemode` (`only`) | `> 5` script `toolResult`s | Same as `swe-agent`; tools called only via QuickJS scripts | 0 |

## `none`

```ts
export default agent({});
```

The model sees the full history on every turn. Use it as the baseline for peak input and cost.

## `truncate`

```ts
export default agent({
  remember: truncate({ threshold: 0.8, target: 0.5 }),
});
```

- **Options & behavior**: `truncate({ threshold?, target? })`. Past `threshold * window` (default `0.8`), pins the first `user` task, inserts `[Earlier messages were dropped to save context.]`, and keeps the newest `target * window` (default `0.5`) tokens at a valid `splitByTokens` boundary.

## `pi`

```ts
export default agent({
  remember: piCompact(),
});
```

- **Options & behavior**: `piCompact({ reserve?, keepRecent? })`. Uses `remainingTokensBelow` for Pi’s reserve rule and Pi’s `findCutPoint` and `compact()` for splitting and summarization. It fires past `window - reserve` (`reserve` defaults to `min(16_384, window / 4)`), keeps `~keepRecent` newest tokens (`min(20_000, (window - reserve) / 2)`), incrementally updates `compactionSummary`, summarizes split-turn prefixes separately, and tracks `<read-files>` and `<modified-files>`.

## `codex`

```ts
export default agent({
  remember: codexCompact({ threshold: 0.9 }),
});
```

- **Options & behavior**: `codexCompact({ threshold?, userBudget?, maxTokens? })`. Follows `openai/codex` checkpoint prompts: past `0.9 * window`, keeps up to `userBudget = 20_000` newest tokens of real `role === "user"` messages via `keepLastTokens`, asks for a handoff summary via `askInContext`, and replaces history with `[...realUserMessages, handoffMessage("codex-summary", ...)]`.

## `claude-code`

```ts
export default agent({
  remember: claudeCodeCompact({ maxFiles: 5 }),
});
```

- **Options & behavior**: `claudeCodeCompact({ maxFiles?, fileChars?, maxTokens? })`. Past `window - Math.min(33_000, window / 4)`, requests `<analysis>` (discarded) plus a 9-section `<summary>` (Primary Request, Key Technical Concepts, Files and Code Sections, Errors and Fixes, Problem Solving, All User Messages, Pending Tasks, Current Work, Optional Next Step), then re-reads up to `maxFiles` (`5`) recent files via `ctx.io.readFile` (up to `fileChars = 20_000` chars each) as `claude-code-file` messages.

## `swe-agent`

```ts
export default agent({
  view: maskObservations({ keepLast: 5 }),
});
```

- **Options & behavior**: `maskObservations({ keepLast?, keepFirst? })`. Past `keepFirst + keepLast` (`0 + 5`) `toolResult`s, replaces older tool outputs in `context` with `Old environment output: (N lines omitted)` while keeping `history` untouched.
- **Difference from `mini-swe-agent`**: `mini-swe-agent` inspired this DSL's imperative loop style, but `swe-agent` is not a replica of `mini-swe-agent`'s minimal bash-only loop; it models full SWE-agent's `LastNObservations` history processor over the shared prompt and four tools.

## `swe-agent-bounded`

```ts
const mask = maskObservations({ keepLast: 5 });

export default agent({
  view: bounded(mask, { limit: 0.9, check: "always" }),
});
```

- **Behavior**: Checks the masked view every turn. If it exceeds `0.9 * window`, `keepNewest` rebuilds the view from the original history, keeping the task and recent turns. If the pinned task, note and overhead alone exceed the budget, the event reports `exceeded: true`. The full history stays intact.

## `gemini-cli`

```ts
export default agent({
  remember: geminiCompact({ threshold: 0.5, preserve: 0.3 }),
});
```

- **Options & behavior**: `geminiCompact({ threshold?, preserve?, maxTokens? })`. Past `0.5 * window`, keeps the newest `preserve` (`30%`) estimated tokens verbatim at a valid cut point and folds the oldest `70%` into `<state_snapshot>` XML (`<overall_goal>`, `<active_constraints>`, `<key_knowledge>`, `<artifact_trail>`, `<file_system_state>`, `<recent_actions>`, `<task_state>`) via two in-context draft/verify passes (falling back to single-pass `summarize` on overflow).

## `plan-execute`

```ts
const planExecute: Program = async (task, run) => {
  const session = start(task, run);
  const plan = await session.ask([session.task], PLAN_PROMPT);

  const execute = agent({
    view: [maskObservations({ keepLast: 8 }), showPlan(plan)],
    remember: [piCompact(), reflectOnErrors(3)],
  });

  return execute(task, run);
};

export default planExecute;
```

- **Behavior**: Combines a tool-free initial plan, last-8 observation masking in `view`, `piCompact` incremental summaries, and reflection nudges after 3 consecutive `isError: true` tool results.

## `pi-codemode`

```ts
export default agent({
  tools: codemode({ mode: "only" }),
  remember: piCompact(),
});
```

- **Behavior**: Same compaction triggers and retention as [`pi`](#pi), with all tool calls executed inside QuickJS scripts; CLI `--tools` overrides `options.tools`. See [Use Code Mode](./codemode).

## `swe-agent-codemode`

```ts
export default agent({
  tools: codemode({ mode: "only" }),
  view: maskObservations({ keepLast: 5 }),
});
```

- **Behavior**: Same masking as [`swe-agent`](#swe-agent) (`> 5` script `toolResult` messages), exposing only `codemode`. See [Use Code Mode](./codemode).
