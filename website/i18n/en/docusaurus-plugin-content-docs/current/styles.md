---
id: styles
title: Built-in styles and compaction
sidebar_position: 3
---

Real coding harnesses handle context pressure in noticeably different ways: some hide verbose terminal outputs on the fly, some summarize older turns near the window limit, some compress early in two verification passes, and some re-read edited source files from disk right after summarizing. `agent-loop-dsl` includes eight runnable styles under `src/styles/` so you can run and compare these designs on top of the exact same model and tools. Before walking through each style, it helps to see the small helper library in `src/lib/compaction.ts` that all of them share.

## The compaction vocabulary (src/lib/compaction.ts)

Every named compaction operator is built with `defineCompaction({ name, when, trigger, rewrite })`. On each call, the wrapper checks `when(msgs, ctx)` first (bypassing `when` only when the loop is recovering from a real context overflow in `remember`); if `rewrite` returns a new array, the wrapper measures token counts before and after and emits a `compaction` event. It also checks two non-blocking postconditions and emits a `compaction-violation` event if either fails: `"no-shrink"` when the output has at least as many tokens as the input, and `"thrash"` when the output stays above `trigger - 0.05 * window`. Neither check alters the returned messages, so faithful reproductions keep their native edge cases while logging them cleanly.

Token counting and history splitting come directly from `pi-sdk`. `tokens(msgs)` estimates total context size by anchoring on the provider-reported token usage of the latest valid assistant reply and adding character-based estimates for newer messages, while `estimate(msgs)` sums per-message estimates alone without anchoring on provider usage. When slicing a conversation into old and recent halves, you cannot cut between an assistant message's `toolCall` and its matching `toolResult`, or the model API will reject the next request as malformed. `splitByTokens(msgs, keepRecentTokens)` wraps `pi`'s `findCutPoint` so cuts always land on a valid user or assistant turn boundary, returning `[older, recent]`.

For compactions that call the language model to write a summary, the library provides two helpers: `askInContext` and `summarize`. Most model APIs maintain a "prompt cache" (reusing server-side state when a new request shares the exact token prefix of the previous turn, which lowers latency and input cost). `askInContext` appends the summary prompt to the live conversation with the same system prompt and tool declarations still attached, setting `toolChoice: "none"` so the model writes prose while reusing the cached prefix; if the conversation has already overflowed, it falls back to `summarize`. `summarize` makes an out-of-band call instead, serializing messages into a `<conversation>` text block under a standalone summarizer system prompt with no tools declared. When a caller sets `maxTokens` to cap visible summary length, `summaryOptions` adds `32,768` tokens of `REASONING_HEADROOM` on reasoning models (since OpenAI-compatible endpoints count internal reasoning and visible text against one `max_tokens` budget) and then trims the returned visible text to `maxTokens`.

```ts
// Writing a compact summary step with the shared vocabulary
import { defineCompaction, pastWindow, splitByTokens, summarize } from "../lib/compaction";
import { handoffMessage } from "../lib/msg";

export const halfSummary = defineCompaction({
  name: "half-summary",
  ...pastWindow(0.8), // fires when tokens(msgs) > 0.8 * ctx.window
  async rewrite(msgs, ctx) {
    const [old, recent] = splitByTokens(msgs, 0.3 * ctx.window);
    if (old.length === 0) return msgs;
    const text = await summarize(old, "List completed edits and remaining tasks concisely.", ctx, { maxTokens: 2000 });
    return [handoffMessage("summary", text, msgs), ...recent];
  },
});
```

## pi: incremental summary keeping recent turns

The `pi` style (`src/styles/pi.ts` and `src/steps/compaction/pi.ts`) delegates directly to `@earendil-works/pi-coding-agent`'s native `shouldCompact` and `compact()` functions, routing its internal model stream through `summarizerStream(ctx)` so summary calls pass through `ctx.io.llm` like any other call. At full-size windows it reserves `reserve = 16,384` tokens of headroom and keeps roughly `keepRecent = 20,000` tokens of recent messages verbatim. At smaller experimental windows, `reserve` scales down to `min(16384, window / 4)` and `keepRecent` scales to `min(20000, (window - reserve) / 2)`.

Whenever `tokens(msgs) > window - reserve`, `piCompact` locates a cut point before the kept suffix, summarizes the older slice into a `compactionSummary` message at index 0, and keeps the recent slice intact. If a single turn is so large that the cut point lands inside it (`isSplitTurn`), `compact()` summarizes the turn prefix separately before merging; if an earlier `compactionSummary` already sits at the head of the history, the new summary updates it incrementally instead of starting over. `piCompact` also scans tool calls in the summarized slice (including literal file paths inside code-mode scripts) and carries `<read-files>` and `<modified-files>` lists forward across compactions.

```ts
// src/styles/pi.ts
import { agent } from "../agent";
import { piCompact } from "../steps/compaction/pi";

export default agent({ remember: piCompact() });
```

## codex: in-context checkpoint handoff at 90%

The `codex` style (`src/styles/codex.ts` and `src/steps/compaction/codex.ts`) reproduces the checkpoint compaction strategy from the OpenAI Codex CLI. It waits until late in the window, firing only when `tokens(msgs)` crosses 90% of `ctx.window` (`threshold = 0.9`). At that point it calls `askInContext` with Codex's checkpoint prompt, asking the model to write a concise handoff summary (progress, decisions made, constraints, and clear next steps) for another language model that will resume the task.

Once the summary comes back, `codexCompact` drops all assistant turns and tool call pairs from the transcript. It filters the history for real user prompts (`m.role === "user"`, excluding synthetic custom messages), keeps the newest ones that fit within `userBudget = 20,000` tokens, and appends a single `codex-summary` message carrying Codex's handoff preamble and the generated summary. That reset frees a large fraction of the window in one shot, though any exact line numbers from recent tool calls that did not make it into the summary have to be read again on later turns.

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

The `claude-code` style (`src/styles/claude-code.ts` and `src/steps/compaction/claude-code.ts`) triggers when `tokens(msgs) > window - min(33_000, window / 4)`. It calls `askInContext` with a prompt condensed from Claude Code's `/compact` template: the model first reasons inside `<analysis>` tags and then writes a `<summary>` block organized into nine numbered sections covering user intent, touched code snippets, errors fixed, and remaining work. The step extracts only the inner `<summary>` text so the scratch `<analysis>` block does not occupy space in the compacted transcript.

After building the summary message, `claude-code` adds a step tailored specifically to code editing: it re-reads recently touched files from disk. Summaries routinely paraphrase code into prose, which makes exact string edits fail on the next turn unless the agent reads the file all over again. `claudeCodeCompact` walks backward through prior `read`, `edit`, and `write` calls, collects up to `maxFiles = 5` distinct paths, reads each file's current contents via `ctx.io.readFile` (truncated to `fileChars = 20,000` characters per file), and appends them as `claude-code-file` messages right after the summary. Supporting this step cleanly is why `readFile` exists on `World`.

```ts
// src/styles/claude-code.ts
import { agent } from "../agent";
import { claudeCodeCompact } from "../steps/compaction/claude-code";

export default agent({ remember: claudeCodeCompact({ maxFiles: 5 }) });
```

## gemini-cli: early trigger and two-pass verified snapshot

The `gemini-cli` style (`src/styles/gemini-cli.ts` and `src/steps/compaction/gemini.ts`) compacts much earlier than the others, firing as soon as `tokens(msgs)` passes 50% of `ctx.window` (`threshold = 0.5`). Using `estimate(msgs)`, it keeps the newest 30% (`preserve = 0.3`) of the conversation intact and folds the oldest 70% into an XML `<state_snapshot>` block containing seven tags (`overall_goal`, `active_constraints`, `key_knowledge`, `artifact_trail`, `file_system_state`, `recent_actions`, and `task_state`). Whenever an older `<state_snapshot>` sits inside the slice being compressed, the prompt instructs the model to carry all still-relevant facts from that snapshot into the updated one.

To catch missing file paths or dropped user constraints before discarding the old turns, `geminiCompact` uses two model calls during normal non-overflow compaction. Pass 1 asks `ctx.io.llm` to reason in a scratchpad and draft the `<state_snapshot>`; pass 2 appends that draft reply to the same conversation and asks the model to audit its own draft and output a corrected `<state_snapshot>`. Only when `ctx.overflow` is set does it fall back to a single out-of-band `summarize` call so compaction can still succeed when the prompt is already at the hard limit.

```ts
// src/styles/gemini-cli.ts
import { agent } from "../agent";
import { geminiCompact } from "../steps/compaction/gemini";

export default agent({ remember: geminiCompact({ threshold: 0.5, preserve: 0.3 }) });
```

## swe-agent and truncate: deterministic no-LLM baselines

Every summary style above pays one or two extra LLM calls per compaction and risks losing details if the model writes a vague summary. The `swe-agent` style (`src/styles/swe-agent.ts` and `src/steps/compaction/mask-observations.ts`) takes a zero-LLM path instead, placing `maskObservations({ keepLast: 5 })` in `view` and leaving `remember` empty. Once the transcript holds more than five `toolResult` messages, every older tool output in that turn's view is replaced with `Old environment output: (N lines omitted)`, while all assistant reasoning and tool arguments stay visible and the underlying transcript keeps every line. Masking in `view` costs zero summary calls, though shifting which message gets masked on each turn modifies an earlier part of the prompt and can reduce prompt-cache hit rates compared to append-only styles.

Alongside the product styles, `src/steps/compaction/truncate.ts` provides a deterministic `remember` baseline, `truncate({ threshold = 0.8, target = 0.5 })`, that also makes zero LLM calls. When history passes 80% of the window, it pins the initial user task message, inserts a one-line truncation marker, and keeps roughly 50% of the window. Because it slices through `splitByTokens`, no tool call ever loses its matching result, keeping the shortened transcript valid for the next API call.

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

The remaining three styles combine orthogonal steps across phases and toolsets. In `plan-execute` (`src/styles/plan-execute.ts`), `init` first asks the model for a numbered plan with tools turned off. On every turn, `view` chains `[maskObservations({ keepLast: 8 }), showPlan(() => current)]` so the plan stays pinned at the top while older tool outputs are masked. After non-final turns, `remember` chains `[piCompact(), reflectOnErrors(3)]` so three tool errors in a row append a prompt telling the agent to pause and revise its plan.

Finally, `pi-codemode` (`src/styles/pi-codemode.ts`) and `swe-agent-codemode` (`src/styles/swe-agent-codemode.ts`) pair `pi`'s incremental summarization and `swe-agent`'s observation masking with `tools: codemode({ mode: "only" })`. In both styles, the model interacts with `bash`, `read`, `edit`, and `write` exclusively by writing JavaScript scripts executed in a sandbox (covered in detail on the next page, [Code mode](./codemode.md)). Every built-in style exports the same `Program` type, so you can swap any of them under identical `--window`, `--tools`, and `--bounded` flags.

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
