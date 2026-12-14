---
id: steps-and-helpers
slug: /reference/steps-and-helpers
title: Steps and Helpers
description: Complete parameter and return-type reference for all built-in steps, compaction combinators, and library helpers.
---

`agent(spec)` is a shorthand for assembling a `Program`, or you can write a `Program` directly. When applying a `Rewrite`, `session.view` scopes it to the current call, while `session.remember` returns a new working history to assign to `history`.

Every step and helper below is exported directly from `src/dsl.ts`:

```ts
import {
  piCompact, codexCompact, claudeCodeCompact, geminiCompact,
  maskObservations, truncate, bounded, keepNewest,
  plan, showPlan, llm, runTools, noToolCalls, direct, codemode, reflectOnErrors,
  defineCompaction, tokens, messageTokens, overhead, askInContext, summarize,
  handoffMessage, user, toolCalls, styles,
} from "./src/dsl";
```

## Compaction Steps

### `piCompact(options?)`

```ts
function piCompact(o?: { reserve?: number; keepRecent?: number }): Rewrite
```

- `reserve?` (`number`): Token headroom before the window limit (`trigger = window - reserve`). Default: `Math.min(16_384, window / 4)`.
- `keepRecent?` (`number`): Approximate recent message tokens kept intact from `findCutPoint`. Default: `Math.min(20_000, (window - reserve) / 2)`.

### `codexCompact(options?)`

```ts
function codexCompact(o?: {
  threshold?: number;
  userBudget?: number;
  maxTokens?: number;
}): Rewrite
```

- `threshold?` (`number`): Window fraction above which compaction fires. Default: `0.9`.
- `userBudget?` (`number`): Token budget for retained `role === "user"` messages (`keepLastTokens`). Default: `20_000`.
- `maxTokens?` (`number`): Optional visible-token cap on the summary (`SummaryCap`). Default: `undefined`.

### `claudeCodeCompact(options?)`

```ts
function claudeCodeCompact(o?: {
  maxFiles?: number;
  fileChars?: number;
  maxTokens?: number;
}): Rewrite
```

- Fires when `tokens(msgs) > window - Math.min(33_000, window / 4)`.
- `maxFiles?` (`number`): Maximum number of recently read/edited/written files re-read via `ctx.io.readFile`. Default: `5`.
- `fileChars?` (`number`): Maximum characters included per re-read file. Default: `20_000`.
- `maxTokens?` (`number`): Optional visible-token cap on the 9-section `<summary>` response. Default: `undefined`.

### `geminiCompact(options?)`

```ts
function geminiCompact(o?: {
  threshold?: number;
  preserve?: number;
  maxTokens?: number;
}): Rewrite
```

- `threshold?` (`number`): Window fraction above which compaction fires. Default: `0.5`.
- `preserve?` (`number`): Fraction of estimated current message tokens (`estimate(msgs)`) kept as recent messages; the oldest `1 - preserve` is folded into `<state_snapshot>`. Default: `0.3`.
- `maxTokens?` (`number`): Optional visible-token cap applied to both draft and verification passes. Default: `undefined`.

### `maskObservations(options?)`

```ts
function maskObservations(o?: { keepLast?: number; keepFirst?: number }): Rewrite
```

- Fires when the number of `toolResult` messages exceeds `keepFirst + keepLast` (no token `trigger`, so checked only for `no-shrink`).
- `keepLast?` (`number`): Number of newest `toolResult` messages left unmasked. Default: `5`.
- `keepFirst?` (`number`): Number of oldest `toolResult` messages left unmasked. Default: `0`.

### `truncate(options?)`

```ts
function truncate(o?: { threshold?: number; target?: number }): Rewrite
```

- `threshold?` (`number`): Window fraction above which truncation fires. Default: `0.8`.
- `target?` (`number`): Target window fraction for kept recent messages (`splitByTokens(rest, target * ctx.window)`), preceded by the pinned first `user` message and a truncation marker. Default: `0.5`.

### `bounded(r, options)` and `keepNewest`

```ts
type Fallback = (pinned: Messages, rest: Messages, limit: number, ctx: Ctx) => Messages;

const keepNewest: Fallback;

function bounded(
  r: Rewrite,
  o: { limit: number; fallback?: Fallback; name?: string; check?: "on-compaction" | "always" },
): Rewrite
```

- `r` (`Rewrite`): Inner compaction step (or chained rewrite).
- `limit` (`number`): Post-compaction ceiling (`<= 1` is multiplied by `ctx.window`; `> 1` is tokens), checked against `messageTokens(out) + overhead(input)` whenever `r` compacted.
- `fallback?` (`Fallback`): Deterministic fallback invoked with `limit - overhead(input)` as its third argument. Default: `keepNewest`.
- `name?` (`string`): `name` field on emitted `bounded-fallback` events. Default: `"bounded"`.

---

## Loop Role and Toolset Steps

- **`plan(onPlan: (plan: string) => void): Rewrite`**: Calls `askInContext` asking for a short numbered plan without tool calls, passes the text to `onPlan`, and returns `msgs` unchanged. Typically placed in `init`.
- **`showPlan(plan: string | (() => string)): Rewrite`**: If the supplied string or getter result is non-empty, prepends `handoffMessage("plan", "Your plan:\n...", [])` at index `0`. Typically placed in `view`.
- **`llm: Think`**: Default `think` step; calls `ctx.io.llm` with `ctx.system`, `context`, and `ctx.tools.declare(ctx.io.tools)`.
- **`runTools(o?: { parallel?: boolean }): Act`**: Default `act` step. Runs world tools via `ctx.io.tool` and local tools via `ctx.tools.local`. Runs concurrently unless `o.parallel === false`, a called tool is in `ctx.tools.local`, or a called tool has `executionMode === "sequential"`. Returns error `ToolResultMessage`s without executing when `reply.stopReason === "length"` or when a tool name is undeclared.
- **`noToolCalls: Stop`**: Default `stop` step; returns `toolCalls(reply).length === 0`.
- **`direct: Toolset`** and **`declaration(t: ToolInfo): Tool`**: Default `Toolset` exposing all four host tools (`bash`, `read`, `edit`, `write`) directly.
- **`codemode(o?: { mode?: "on" | "only" }): Toolset`** and **`CODEMODE = "codemode"`**: Exposes the QuickJS `codemode` sandbox tool. `mode` defaults to `"only"` (only `codemode` declared); `"on"` declares both direct tools and `codemode`.
- **`reflectOnErrors(k?: number): Rewrite`**: Default `k = 3`. Counts trailing consecutive `toolResult` messages with `isError: true` since the last success or `"nudge"` message; if `streak >= k` and the last message is a `toolResult`, appends a `"nudge"` `handoffMessage`.

---

## Compaction Builders and Token Helpers (`src/lib/compaction.ts`)

### `compaction(spec)`

`compaction` returns a regular `Rewrite` and uses the same triggers, recovery and diagnostics as `defineCompaction`. Destructure `window`, `turn`, `overflow` and three operations from the second argument of `rewrite(history, context)`. New messages are stamped against the full input history.

- `summarize(messages, { prompt?, maxTokens?, mode? })` returns a summary message tagged with the policy name. Options are optional. The default prompt asks for a handoff. The default `mode: "in-context"` uses `askInContext`. Choose `mode: "standalone"` for a separate request.
- `note(text, kind?)` creates a message. The default kind is the policy name.
- `readFile(path, { maxChars? })` returns a message with the path and current contents, in full by default. It returns `undefined` when the underlying read does. Both model calls and file reads go through `run.io`.
- `maskOldResults(history, { keepLast?, keepFirst? })` is a standalone synchronous function. It keeps the last five and first zero tool results by default. It returns the rewritten messages without emitting a separate compaction event.

For custom model requests or raw text parsing, use `defineCompaction` and the full `Ctx` below. See the [compaction guide](../guides/write-compaction).

### `defineCompaction(spec)`

```ts
const THRASH_MARGIN = 0.05;

interface CompactionCondition {
  (history: Messages, ctx: Ctx): boolean;
  trigger?: (ctx: Ctx) => number;
}

interface CompactionSpec {
  name: string;
  when: CompactionCondition;
  rewrite: Rewrite;
  trigger?: (ctx: Ctx) => number;
  margin?: number; // default: THRASH_MARGIN (0.05)
}

function defineCompaction(c: CompactionSpec): Rewrite
```

Any predicate works as `when`. If it carries a token threshold, `defineCompaction` uses that threshold to check for thrashing. An explicit `spec.trigger` takes precedence for diagnostics only.

### Token Measurement and Trigger Helpers

- **`tokens(msgs: Messages): number`**: Context token estimate from `pi-ai`'s `estimateContextTokens`, anchored on the provider-reported usage of the latest valid assistant reply when present.
- **`messageTokens(msgs: Messages): number`**: Unanchored token estimate of `msgs` alone (`pi-ai` `estimateMessageTokens`, ~3.5 chars/token).
- **`overhead(msgs: Messages): number`**: `Math.max(0, tokens(msgs) - messageTokens(msgs))` (captures system prompt, tool schemas, and provider tokenizer difference when usage-anchored; `0` when unanchored).
- **`estimate(msgs: Messages): number`**: Per-message token estimate using `pi-coding-agent`'s `estimateTokens` (~4 chars/token, matching `findCutPoint`, `splitByTokens`, and `keepLastTokens`).
- **`windowUsed(fraction)`** fires when `tokens(history) > fraction * ctx.window` and supplies that token threshold.
- **`remainingTokensBelow(reserve)`** fires when the remaining tokens fall strictly below the reserve. Pass a number or a function of the window size, as in `remainingTokensBelow(w => Math.min(16_384, w / 4))`.
- **`overWindow(fraction: number): (msgs: Messages, ctx: Ctx) => boolean`**: Returns `tokens(msgs) > fraction * ctx.window`. Used alone, this legacy predicate enables only the shrink check.
- **`pastWindow(fraction: number)`**: Returns `{ when: overWindow(fraction), trigger: (ctx) => fraction * ctx.window }`.

### Splitting and Masking Helpers

- **`cutPoint(msgs: Messages, keepRecentTokens: number)`**: Wraps `pi-coding-agent`'s `findCutPoint` over a plain `Messages` array so cuts never separate a `toolCall` from its `toolResult`.
- **`splitByTokens(msgs: Messages, keepRecentTokens: number): [Messages, Messages]`**: Splits `msgs` into `[older, recent]` at `cutPoint(msgs, keepRecentTokens).firstKeptEntryIndex`.
- **`keepLastTokens(msgs: Messages, budget: number): Messages`**: Walks backward keeping the newest messages that fit within `budget` (`estimateTokens` scale).
- **`mask<M extends AgentMessage>(m: M, text: string, msgs: Messages): M`**: Replaces `m.content` with `[{ type: "text", text }]` and stamps `timestamp: stampAfter(msgs)`.

### Summarization and Text Helpers

- **`askInContext(msgs: Messages, prompt: string, ctx: Ctx, o?: { system?: string } & SummaryCap): Promise<string>`**: Requests an in-context summary (`toolChoice: "none"`, tools still declared for cache hits), automatically falling back to `summarize()` on overflow or empty text.
- **`summarize(msgs: Messages, instructions: string, ctx: Ctx, o?: SummaryCap): Promise<string>`**: Serializes `msgs` into `<conversation>...</conversation>` and calls `ctx.io.llm` out of band (`cacheRetention: "none"`, no tools).
- **`inContextRequest(msgs, prompt, ctx, system?, o?)`**: Builds the `LLMRequest` sent by `askInContext`.
- **`summarizerStream(ctx: Ctx): StreamFn`**: Adapts `ctx.io.llm` into a `pi-agent-core` `StreamFn` (used by `piCompact`).
- **`SummaryCap` (`{ maxTokens?: number }`)**, **`REASONING_HEADROOM = 32_768`**, **`summaryOptions(ctx, o)`**, **`summaryText(reply, what, o?)`**, **`capText(text, maxTokens)`**: Enforce visible-text token budgets on summaries while preserving reasoning headroom when `ctx.io.thinking` is active.
- **`extractXmlTag(text: string, tag: string): string | undefined`**: Returns the trimmed inner text of the last complete `<tag>...</tag>` match.
- **`answerText(reply: AssistantMessage, what: string): string`**: Extracts trimmed text from `reply` or throws on `"error"`, `"aborted"`, or `"length"` stop reasons.

---

## Message Helpers (`src/lib/msg.ts`) and `styles`

- **`stampAfter(msgs: Messages): number`**: Returns `max(m.timestamp) + 1` (`1` on empty `msgs`) for replay-deterministic message timestamps.
- **`user(text: string, after?: Messages): AgentMessage`**: Creates `{ role: "user", content: text, timestamp: stampAfter(after) }`.
- **`handoffMessage(kind: string, text: string, after: Messages): AgentMessage`**: Creates `{ role: "custom", customType: kind, content: text, display: true, timestamp: stampAfter(after) }`. Rendered to the model as a user message without matching `role === "user"`.
- **`textOf(m: AgentMessage): string`**: Extracts visible text from any `AgentMessage` variant (`compactionSummary`, `branchSummary`, `bashExecution`, `system`, `user`, `assistant`, `toolResult`, `custom`).
- **`isAssistant(m?: AgentMessage): m is AssistantMessage`**: Type guard for `role === "assistant"`.
- **`toolCalls(m?: AgentMessage): ToolCall[]`**: Extracts `ToolCall` items from an assistant message (`[]` for any other message).
- **`fileOps(c: ToolCall): { tool: string; path: string }[]`**: Extracts `{ tool, path }` pairs from direct `read`/`edit`/`write` calls and literal `path` properties inside `codemode` JavaScript `tools.read/edit/write(...)` calls.
- **`styles: Record<string, Program>`**: Map of the eleven built-in styles (`"none"`, `"truncate"`, `"pi"`, `"codex"`, `"claude-code"`, `"swe-agent"`, `"swe-agent-bounded"`, `"gemini-cli"`, `"plan-execute"`, `"pi-codemode"`, `"swe-agent-codemode"`).
