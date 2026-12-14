---
id: steps-and-helpers
slug: /reference/steps-and-helpers
title: Step 与辅助函数
description: 全部内置 compaction step、loop step、工具集与消息辅助函数的参数与返回值参考。
---

`agent(spec)` 是组装 `Program` 的简写，也可直接编写 `Program`。应用 `Rewrite` 时，`session.view` 仅作用于当前调用，`session.remember` 的结果赋给 `history` 后会影响后续轮次。

以下所有 step 与辅助函数均由 `src/dsl.ts` 直接导出：

```ts
import {
  piCompact, codexCompact, claudeCodeCompact, geminiCompact,
  maskObservations, truncate, bounded, keepNewest,
  plan, showPlan, llm, runTools, noToolCalls, direct, codemode, reflectOnErrors,
  defineCompaction, tokens, messageTokens, overhead, askInContext, summarize,
  handoffMessage, user, toolCalls, styles,
} from "./src/dsl";
```

## Compaction Step

### `piCompact(options?)`

```ts
function piCompact(o?: { reserve?: number; keepRecent?: number }): Rewrite
```

- `reserve?` (`number`)：距离窗口上限预留的余量（触发线为 `window - reserve`）。默认值：`Math.min(16_384, window / 4)`。
- `keepRecent?` (`number`)：由 `findCutPoint` 保留的最新原始消息大致 token 数。默认值：`Math.min(20_000, (window - reserve) / 2)`。

### `codexCompact(options?)`

```ts
function codexCompact(o?: {
  threshold?: number;
  userBudget?: number;
  maxTokens?: number;
}): Rewrite
```

- `threshold?` (`number`)：触发压缩的窗口比例。默认值：`0.9`。
- `userBudget?` (`number`)：保留真实 `role === "user"` 消息的最大 token 预算（`keepLastTokens`）。默认值：`20_000`。
- `maxTokens?` (`number`)：交接摘要可见正文的 token 上限（`SummaryCap`）。默认值：`undefined`。

### `claudeCodeCompact(options?)`

```ts
function claudeCodeCompact(o?: {
  maxFiles?: number;
  fileChars?: number;
  maxTokens?: number;
}): Rewrite
```

- 触发条件固定为 `tokens(msgs) > window - Math.min(33_000, window / 4)`。
- `maxFiles?` (`number`)：压缩后通过 `ctx.io.readFile` 重读的最近接触文件最大数量。默认值：`5`。
- `fileChars?` (`number`)：每个重读文件附带的最大字符数。默认值：`20_000`。
- `maxTokens?` (`number`)：9 节 `<summary>` 响应可见正文的 token 上限。默认值：`undefined`。

### `geminiCompact(options?)`

```ts
function geminiCompact(o?: {
  threshold?: number;
  preserve?: number;
  maxTokens?: number;
}): Rewrite
```

- `threshold?` (`number`)：触发压缩的窗口比例。默认值：`0.5`。
- `preserve?` (`number`)：按当前消息估算体积（`estimate(msgs)`）原样保留在末尾的比例；最早的 `1 - preserve` 部分被折叠进 `<state_snapshot>`。默认值：`0.3`。
- `maxTokens?` (`number`)：同时作用于初稿与自检两轮调用的可见文本 token 上限。默认值：`undefined`。

### `maskObservations(options?)`

```ts
function maskObservations(o?: { keepLast?: number; keepFirst?: number }): Rewrite
```

- 当 `toolResult` 消息条数超过 `keepFirst + keepLast` 时触发（无 token `trigger`，契约仅检查 `no-shrink`）。
- `keepLast?` (`number`)：末尾保留不遮盖的最新 `toolResult` 条数。默认值：`5`。
- `keepFirst?` (`number`)：开头保留不遮盖的最早 `toolResult` 条数。默认值：`0`。

### `truncate(options?)`

```ts
function truncate(o?: { threshold?: number; target?: number }): Rewrite
```

- `threshold?` (`number`)：触发截断的窗口比例。默认值：`0.8`。
- `target?` (`number`)：截断后保留最近消息的目标窗口比例（`splitByTokens(rest, target * ctx.window)`），前面固定附上首条 `user` 任务消息与一行截断提示。默认值：`0.5`。

### `bounded(r, options)` 与 `keepNewest`

```ts
type Fallback = (pinned: Messages, rest: Messages, limit: number, ctx: Ctx) => Messages;

const keepNewest: Fallback;

function bounded(
  r: Rewrite,
  o: { limit: number; fallback?: Fallback; name?: string; check?: "on-compaction" | "always" },
): Rewrite
```

- `r` (`Rewrite`)：被包裹的内层 compaction（或串联后的 `Rewrite`）。
- `limit` (`number`)：压缩后体积上限（`<= 1` 时乘以 `ctx.window`，`> 1` 时直接作为 token 数），在内层发生压缩时校验 `messageTokens(out) + overhead(input) <= limit`。
- `fallback?` (`Fallback`)：超限时调用的确定性兜底函数，其第三个参数已扣除 `overhead(input)`（即 `limit - overhead`）。默认值：`keepNewest`。
- `name?` (`string`)：`bounded-fallback` 事件中的 `name` 字段。默认值：`"bounded"`。

---

## Loop 角色与工具集 Step

- **`plan(onPlan: (plan: string) => void): Rewrite`**：调用 `askInContext` 请求模型在不调工具的情况下输出编号计划，将文本传给 `onPlan` 后原样返回 `msgs`。通常放在 `init`。
- **`showPlan(plan: string | (() => string)): Rewrite`**：若计划文本或函数返回值非空，在消息列表最前面插入 `handoffMessage("plan", "Your plan:\n...", [])`。通常放在 `view`。
- **`llm: Think`**：默认 `think` 实现，用 `ctx.system`、`context` 与 `ctx.tools.declare(ctx.io.tools)` 调用 `ctx.io.llm`。
- **`runTools(o?: { parallel?: boolean }): Act`**：默认 `act` 实现。通过 `ctx.io.tool` 运行外部工具，通过 `ctx.tools.local` 运行本地工具。默认并发执行；当 `o.parallel === false`、包含本地工具或某工具声明 `executionMode === "sequential"` 时改为顺序执行。当 `reply.stopReason === "length"` 或工具未声明时直接返回错误结果而不实际执行。
- **`noToolCalls: Stop`**：默认 `stop` 实现，等价于 `toolCalls(reply).length === 0`。
- **`direct: Toolset`** 与 **`declaration(t: ToolInfo): Tool`**：默认工具暴露模式，直接声明四个底层工具（`bash`、`read`、`edit`、`write`）。
- **`codemode(o?: { mode?: "on" | "only" }): Toolset`** 与 **`CODEMODE = "codemode"`**：暴露 QuickJS `codemode` 工具。`mode` 默认为 `"only"`（仅声明 `codemode`）；设为 `"on"` 时同时声明直接工具与 `codemode`。
- **`reflectOnErrors(k?: number): Rewrite`**：默认 `k = 3`。统计自上一次成功工具结果或 `"nudge"` 消息以来末尾连续失败的 `toolResult` 条数；若 `streak >= k` 且最后一条消息是 `toolResult`，追加一条 `"nudge"` 反思提示。

---

## Compaction 构造器与 Token 辅助函数（`src/lib/compaction.ts`）

### `compaction(spec)`

`compaction` 返回普通的 `Rewrite`，使用 `defineCompaction` 的触发、恢复和诊断机制。`rewrite(history, context)` 可以从 `context` 解构 `window`、`turn`、`overflow` 和三个操作。每条新消息都根据本次完整输入生成时间戳。

- `summarize(messages, { prompt?, maxTokens?, mode? })` 返回摘要消息，消息类型名为策略的 `name`。省略选项时使用通用交接提示词，默认 `mode: "in-context"` 经 `askInContext` 请求摘要。`mode: "standalone"` 使用独立摘要请求。
- `note(text, kind?)` 创建一条消息，`kind` 默认为策略名。
- `readFile(path, { maxChars? })` 返回带路径和当前文件内容的消息，默认保留全文。底层读取返回 `undefined` 时跳过该文件。模型请求和文件读取都经过 `run.io`。
- `maskOldResults(history, { keepLast?, keepFirst? })` 是独立的同步函数，默认保留最后 5 条工具结果，开头保留 0 条。它只返回改写后的消息，不单独记录压缩事件。

需要直接构建模型请求或解析原始文本时，用下方的 `defineCompaction` 和完整 `Ctx`。参见[压缩教程](../guides/write-compaction)。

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
  margin?: number; // 默认值：THRASH_MARGIN (0.05)
}

function defineCompaction(c: CompactionSpec): Rewrite
```

普通函数可以直接用作 `when`。如果条件自带 token 阈值，`defineCompaction` 会用它检查 `thrash`。显式传入的 `spec.trigger` 优先，只影响诊断。

### Token 度量与触发辅助函数

- **`tokens(msgs: Messages): number`**：调用 `pi-ai` 的 `estimateContextTokens` 估算当前上下文 token 数；若存在有效的助手回复用量，则自动锚定在该次服务端真实用量上。
- **`messageTokens(msgs: Messages): number`**：纯消息列表的无锚定 token 估算（`pi-ai` 的 `estimateMessageTokens`，约每 token 3.5 字符）。
- **`overhead(msgs: Messages): number`**：`Math.max(0, tokens(msgs) - messageTokens(msgs))`，反映服务端用量锚点中除消息正文外的附加开销（system prompt、工具 schema 及分词器差异；未锚定时为 `0`）。
- **`estimate(msgs: Messages): number`**：采用 `pi-coding-agent` 的 `estimateTokens`（约每 token 4 字符）逐条累加，与 `findCutPoint`、`splitByTokens`、`keepLastTokens` 标尺一致。
- **`windowUsed(fraction)`** 在 `tokens(history) > fraction * ctx.window` 时触发，并提供对应的 token 阈值。
- **`remainingTokensBelow(reserve)`** 在剩余 token 数严格小于预留量时触发。可传入固定值或根据窗口大小计算预留量的函数，例如 `remainingTokensBelow(w => Math.min(16_384, w / 4))`。
- **`overWindow(fraction: number): (msgs: Messages, ctx: Ctx) => boolean`**：判断 `tokens(msgs) > fraction * ctx.window`。此旧接口单独使用时只检查 `no-shrink`。
- **`pastWindow(fraction: number)`**：返回 `{ when: overWindow(fraction), trigger: (ctx) => fraction * ctx.window }`。

### 切分与遮盖辅助函数

- **`cutPoint(msgs: Messages, keepRecentTokens: number)`**：在普通 `Messages` 数组上封装 `pi-coding-agent` 的 `findCutPoint`，保证切分点绝不会把 `toolCall` 与对应的 `toolResult` 拆散。
- **`splitByTokens(msgs: Messages, keepRecentTokens: number): [Messages, Messages]`**：按 `cutPoint(msgs, keepRecentTokens).firstKeptEntryIndex` 将消息切为 `[older, recent]`。
- **`keepLastTokens(msgs: Messages, budget: number): Messages`**：从末尾向前挑选能放进 `budget`（`estimateTokens` 标尺）的最新消息子序列。
- **`mask<M extends AgentMessage>(m: M, text: string, msgs: Messages): M`**：将消息正文替换为 `[{ type: "text", text }]`，并将时间戳重设为 `stampAfter(msgs)`。

### 模型摘要与文本提取辅助函数

- **`askInContext(msgs: Messages, prompt: string, ctx: Ctx, o?: { system?: string } & SummaryCap): Promise<string>`**：在原对话末尾追加请求做上下文内摘要（保留工具声明以命中缓存，`toolChoice: "none"`）；遇到窗口溢出或空文本回复时自动回退到 `summarize()`。
- **`summarize(msgs: Messages, instructions: string, ctx: Ctx, o?: SummaryCap): Promise<string>`**：将 `msgs` 序列化进 `<conversation>...</conversation>`，发起无工具独立摘要调用（`cacheRetention: "none"`）。
- **`inContextRequest(msgs, prompt, ctx, system?, o?)`**：构造 `askInContext` 发送的 `LLMRequest`。
- **`summarizerStream(ctx: Ctx): StreamFn`**：将 `ctx.io.llm` 适配为 `pi-agent-core` 的 `StreamFn`（供 `piCompact` 使用）。
- **`SummaryCap`（`{ maxTokens?: number }`）**、**`REASONING_HEADROOM = 32_768`**、**`summaryOptions(ctx, o)`**、**`summaryText(reply, what, o?)`**、**`capText(text, maxTokens)`**：在推理模型开启 `thinking` 时预留思考 token 余量，并对最终可见摘要文本执行 `maxTokens` 长度上限裁剪。
- **`extractXmlTag(text: string, tag: string): string | undefined`**：提取文本中最后一个完整 `<tag>...</tag>` 块的内部文本。
- **`answerText(reply: AssistantMessage, what: string): string`**：提取助手回复文本；若 `stopReason` 为 `"error"`、`"aborted"` 或 `"length"` 则抛出异常。

---

## 消息辅助函数（`src/lib/msg.ts`）与 `styles`

- **`stampAfter(msgs: Messages): number`**：返回 `max(m.timestamp) + 1`（空列表时返回 `1`），确保插入消息的时间戳在离线回放时完全确定。
- **`user(text: string, after?: Messages): AgentMessage`**：构造 `{ role: "user", content: text, timestamp: stampAfter(after) }`。
- **`handoffMessage(kind: string, text: string, after: Messages): AgentMessage`**：构造 `{ role: "custom", customType: kind, content: text, display: true, timestamp: stampAfter(after) }`。发给模型时渲染为用户侧消息，同时不会被 `role === "user"` 过滤器误判为真实用户输入。
- **`textOf(m: AgentMessage): string`**：读取任意 `AgentMessage` 变体（`compactionSummary`、`branchSummary`、`bashExecution`、`system`、`user`、`assistant`、`toolResult`、`custom`）的可见文本。
- **`isAssistant(m?: AgentMessage): m is AssistantMessage`**：判断消息是否为 `role === "assistant"`。
- **`toolCalls(m?: AgentMessage): ToolCall[]`**：提取助手消息中的所有 `ToolCall`（非助手消息返回 `[]`）。
- **`fileOps(c: ToolCall): { tool: string; path: string }[]`**：从直接调用的 `read`/`edit`/`write` 以及 `codemode` 脚本内 `tools.read/edit/write(...)` 的字面量 `path` 参数中按序提取 `{ tool, path }`。
- **`styles: Record<string, Program>`**：包含十一个内置 style 的映射表（`"none"`、`"truncate"`、`"pi"`、`"codex"`、`"claude-code"`、`"swe-agent"`、`"swe-agent-bounded"`、`"gemini-cli"`、`"plan-execute"`、`"pi-codemode"`、`"swe-agent-codemode"`）。
