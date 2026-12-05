---
id: styles
title: Built-in styles and compaction
sidebar_position: 3
---

Coding harnesses manage long histories in distinct ways as conversations approach the context window limit. Some hide older terminal outputs per turn, while others summarize history near the window ceiling. Others compress past the halfway mark in two verification passes, or re-read edited files from disk after summarizing. `agent-loop-dsl` ships eight runnable styles in `src/styles/` to compare these designs on the same base.

## The shared compaction helpers (src/lib/compaction.ts)

Every named compaction step is built with `defineCompaction` in `src/lib/compaction.ts`. On normal turns, the wrapper checks `when(msgs, ctx)` first to decide whether to run. When the main loop is recovering from a context overflow inside `remember`, the wrapper skips `when` and runs immediately. Whenever `rewrite` returns a new array (or throws an error), the wrapper emits a `compaction` event with token counts before and after.

Every time a compaction triggers (even when `rewrite` returns `msgs` unchanged), the wrapper also checks two postconditions. The first check is `"no-shrink"`, emitted when message-only token counts satisfy `messageTokens(after) >= messageTokens(before)`. Separately, `overhead(before)` measures the extra system-prompt and tool-schema usage reported by the provider on the latest reply. The second check, `"thrash"`, runs when a token `trigger` is set and emits a violation if `messageTokens(after) + overhead(before) >= trigger - 0.05 * window`. Neither check alters the returned array, so built-in styles keep their native behavior while logging every edge case.

Token counting and cut-point search come directly from `pi-sdk`. `tokens(msgs)` anchors on the provider usage of the latest valid assistant reply and adds newer messages, while `messageTokens(msgs)` uses the same `chars / 3.5` scale without usage anchoring. `estimate(msgs)` sums messages on `pi-coding-agent`'s `chars / 4` scale, matching the scale of `splitByTokens` and `keepLastTokens`.

When splitting history, you cannot cut between an assistant `toolCall` and its `toolResult`, or the model API will reject the next call. `splitByTokens` wraps `pi`'s `findCutPoint` so cuts always land on valid user or assistant boundaries and return `[older, recent]`. To insert a summary note, steps call `handoffMessage` in `src/lib/msg.ts`, creating a custom message that does not match `role === "user"` filters.

Steps that ask the model for a summary call either `askInContext` or `summarize`. Most model APIs provide a "prompt cache" that reuses server state when a new request shares the previous turn's prefix, lowering latency and input cost. `askInContext` appends the summary prompt to the live conversation with the same system prompt and tools attached, setting `toolChoice: "none"` to hit the cache. If the conversation has already overflowed, `askInContext` falls back to `summarize`.

`summarize` makes a standalone out-of-band request: it serializes messages into a `<conversation>` block under a dedicated summarizer prompt with no tools. Callers can also pass `maxTokens` to cap visible summary length. On OpenAI-compatible endpoints, reasoning models share one `max_tokens` budget between internal reasoning and visible text. When a reasoning model runs with `thinking` enabled (not `"off"`), `summaryOptions` adds `32,768` tokens of headroom (clamped to `model.maxTokens`) and trims the visible reply to `maxTokens`.

```ts
// Writing a summary compaction step with the shared helpers
import { defineCompaction, pastWindow, splitByTokens, summarize } from "../lib/compaction";
import { handoffMessage } from "../lib/msg";

export const halfSummary = defineCompaction({
  name: "half-summary",
  ...pastWindow(0.8), // fires when tokens(msgs) > 0.8 * ctx.window
  async rewrite(msgs, ctx) {
    const [old, recent] = splitByTokens(msgs, 0.3 * ctx.window);
    if (old.length === 0) return msgs;
    const text = await summarize(old, "List completed edits and remaining tasks in short bullets.", ctx, { maxTokens: 2000 });
    return [handoffMessage("summary", text, msgs), ...recent];
  },
});
```

## pi: incremental summary keeping recent turns

The `pi` style lives in `src/styles/pi.ts` and `src/steps/compaction/pi.ts`. It calls `pi-coding-agent`'s native `shouldCompact` and `compact()` functions directly. Internal summary requests pass through `summarizerStream(ctx)` into `ctx.io.llm`, so they count toward fuel and replay logs. At large windows it reserves `reserve = 16,384` tokens and keeps roughly `keepRecent = 20,000` tokens of recent turns, scaling both down proportionally at smaller windows.

When `tokens(msgs) > window - reserve`, `piCompact` cuts before the kept suffix and summarizes older turns into a `compactionSummary` message at index 0. If the cut lands inside an oversized turn (`isSplitTurn`), `compact()` summarizes the turn prefix separately before merging. If an earlier `compactionSummary` sits at index 0, the new summary updates it incrementally. It also scans tool calls and script literals for file paths, carrying `<read-files>` and `<modified-files>` lists forward.

```ts
// src/styles/pi.ts
import { agent } from "../agent";
import { piCompact } from "../steps/compaction/pi";

export default agent({ remember: piCompact() });
```

## codex: in-context checkpoint handoff at 90%

The `codex` style in `src/styles/codex.ts` and `src/steps/compaction/codex.ts` reproduces checkpoint compaction from the OpenAI Codex CLI. It triggers late, waiting until `tokens(msgs)` passes 90% of `ctx.window` (`threshold = 0.9`). Once triggered, it calls `askInContext` with Codex's checkpoint prompt, asking for a handoff summary of progress, decisions, constraints, and next steps.

After receiving the summary, `codexCompact` drops all assistant replies and tool call pairs from history. It keeps the newest real user prompts (`m.role === "user"`) within a `20,000`-token budget and appends a `codex-summary` message with Codex's handoff preamble. This reset frees most of the context window at once. If exact line numbers from recent tool calls were omitted from the summary, the agent re-reads those files on later turns.

```ts
// Core logic from src/steps/compaction/codex.ts
export const codexCompact = ({ threshold = 0.9, userBudget = 20_000, maxTokens = undefined as number | undefined } = {}) =>
  defineCompaction({
    name: "codex",
    ...pastWindow(threshold),
    async rewrite(msgs, ctx) {
      const summary = await askInContext(msgs, PROMPT, ctx, { maxTokens });
      const realUserMessages = keepLastTokens(msgs.filter((m) => m.role === "user"), userBudget);
      return [...realUserMessages, handoffMessage("codex-summary", `${PREFIX}\n${summary}`, msgs)];
    },
  });
```

## claude-code: nine-section summary plus re-read files

The `claude-code` style lives in `src/styles/claude-code.ts` and `src/steps/compaction/claude-code.ts`. It triggers when `tokens(msgs)` passes `window - min(33_000, window / 4)`. The step calls `askInContext` with a prompt condensed from Claude Code's `/compact` template, asking for an `<analysis>` draft followed by a nine-section `<summary>`. It extracts only the inner `<summary>` text and discards `<analysis>` to save space.

After building the summary, `claude-code` re-reads recently touched files from disk. Prose summaries often paraphrase code snippets, causing exact string edits to fail on the next turn unless the file is read again. `claudeCodeCompact` walks backward through prior file tool calls to collect up to 5 distinct paths. It reads each file's current text via `ctx.io.readFile` (capped at 20,000 characters per file) and appends `claude-code-file` messages, which is why `World` includes `readFile`.

```ts
// src/styles/claude-code.ts
import { agent } from "../agent";
import { claudeCodeCompact } from "../steps/compaction/claude-code";

export default agent({ remember: claudeCodeCompact({ maxFiles: 5 }) });
```

## gemini-cli: 50% trigger and two-pass verified snapshot

The `gemini-cli` style lives in `src/styles/gemini-cli.ts` and `src/steps/compaction/gemini.ts`. It compacts once `tokens(msgs)` crosses 50% of `ctx.window` (`threshold = 0.5`). Using `estimate(msgs)`, it keeps the newest 30% of turns and compresses the oldest 70% into an XML `<state_snapshot>`. The snapshot has seven tags covering goals, constraints, knowledge, file trail, and task state, and merges any earlier `<state_snapshot>` in the compressed slice.

To catch missing file paths or constraints, `geminiCompact` runs two model calls by default. Pass 1 asks `ctx.io.llm` to reason in a scratchpad and draft a `<state_snapshot>`. Pass 2 appends that draft to the conversation and asks the model to check for omissions and output a revised `<state_snapshot>`. If `ctx.overflow` is set or pass 1 overflows, it falls back to one out-of-band `summarize` call, and if pass 2 overflows, it keeps the pass-1 draft.

```ts
// src/styles/gemini-cli.ts
import { agent } from "../agent";
import { geminiCompact } from "../steps/compaction/gemini";

export default agent({ remember: geminiCompact({ threshold: 0.5, preserve: 0.3 }) });
```

## swe-agent and truncate: deterministic baselines without LLM summaries

Each summary style above makes one or two extra model calls per compaction and risks losing details when a summary is vague. The `swe-agent` style (`src/styles/swe-agent.ts`) makes no summary calls. It puts `maskObservations({ keepLast: 5 })` in `view` and leaves `remember` empty. Once history contains more than five `toolResult` messages, that turn's view replaces older tool outputs with a one-line placeholder while keeping assistant reasoning and tool arguments intact. Because each new turn shifts which earlier message gets masked and changes the prompt prefix, prompt-cache hit rates are usually lower than in styles that compact near the window limit.

Alongside the product styles, `src/steps/compaction/truncate.ts` provides a deterministic `remember` baseline, `truncate({ threshold = 0.8, target = 0.5 })`. Like `swe-agent`, it makes no model calls. Past 80% of the window, it pins the initial user task message, inserts a one-line marker, and keeps roughly 50% of the window. It slices through `splitByTokens` so every tool call stays paired with its result.

```ts
// Core logic from src/steps/compaction/mask-observations.ts
export const maskObservations = ({ keepLast = 5, keepFirst = 0 } = {}) =>
  defineCompaction({
    name: "mask-observations",
    when: (msgs) => observations(msgs).length > keepFirst + keepLast,
    rewrite(msgs) {
      const obs = observations(msgs);
      const hide = new Set(obs.slice(keepFirst, obs.length - keepLast));
      return msgs.map((m, i) =>
        hide.has(i) && m.role === "toolResult"
          ? mask(m, `Old environment output: (${textOf(m).split("\n").length} lines omitted)`, msgs)
          : m);
    },
  });
```

## Composed and code-mode styles (plan-execute, pi-codemode, swe-agent-codemode)

Three more styles combine steps across phases and tool modes. In `plan-execute` (`src/styles/plan-execute.ts`), `init: plan(...)` asks the model for a numbered plan before turn 1. Before each turn, `view` masks tool outputs older than eight results and pins the plan at the top via `showPlan`. After non-final turns, `remember` runs `piCompact()` and `reflectOnErrors(3)` to prompt a plan revision after three tool errors in a row.

The final two styles are `pi-codemode` and `swe-agent-codemode` under `src/styles/`. They keep `pi` summarization and `swe-agent` view masking respectively, while setting `tools` to `codemode({ mode: "only" })`. In both styles, the model calls the four coding tools by writing sandboxed JavaScript scripts (covered on [Code mode](./codemode.md)). All eight styles export the same `Program` type and swap directly in CLI runs and Harbor benchmarks.

```ts
// src/styles/pi-codemode.ts and src/styles/swe-agent-codemode.ts
export const piCodemode = agent({ tools: codemode({ mode: "only" }), remember: piCompact() });
export const sweAgentCodemode = agent({ tools: codemode({ mode: "only" }), view: maskObservations({ keepLast: 5 }) });
```

| Style / operator | Phase | Trigger condition | Extra LLM calls per compaction | What remains after compaction |
| :--- | :--- | :--- | :--- | :--- |
| `pi` | `remember` | `tokens > window - min(16384, window/4)` | 1 (2 when splitting an oversized turn) | Incremental summary + file lists + newest ~`20k` tokens |
| `codex` | `remember` | `tokens > 0.9 * window` | 1 (`askInContext`) | Real user messages up to `20k` tokens + handoff summary |
| `claude-code` | `remember` | `tokens > window - min(33000, window/4)` | 1 (`askInContext`, plus up to 5 `readFile` calls) | 9-section summary + up to 5 recent files (20k chars each) |
| `gemini-cli` | `remember` | `tokens > 0.5 * window` | 2 (draft + verify; 1 on overflow) | `<state_snapshot>` XML + newest ~30% of history |
| `swe-agent` | `view` | `toolResult` count `> 5` | 0 | Full transcript kept; turn view shows last 5 tool outputs in full |
| `plan-execute` | `init` + `view` + `remember` | Turn-0 plan; `> 8` tool results in view; `pi` trigger or 3 tool errors | 1 upfront plan; 1 to 2 per `pi` compaction | Pinned plan + last 8 tool outputs + `pi` summary + error nudge |
| `pi-codemode` | `remember` (`codemode-only`) | Same as `pi` | Same as `pi` | Same as `pi`, with tool calls wrapped as script pairs |
| `swe-agent-codemode` | `view` (`codemode-only`) | Same as `swe-agent` | 0 | Same as `swe-agent`, masking older script outputs |
| `truncate` (operator) | Typically `remember` | `tokens > 0.8 * window` | 0 | Initial user task + marker + newest ~`0.5 * window` |
