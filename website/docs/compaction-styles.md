---
id: compaction-styles
title: Compaction Styles
sidebar_position: 4
---

# Compaction Styles

`agent-loop-dsl` 内置了 7 种可直接通过 `dslh --style <name>` 运行的风格（外加一个无 LLM 压缩基线 `truncate`）。所有风格共享完全相同的系统提示词（`CODING_AGENT`）、相同的工具集（`bash`、`read`、`edit`、`write`）以及相同的停止条件（`noToolCalls`），唯一差异在于 `init`、`view` 与 `remember` 三个角色上的配置。

## 总览对比

| Style | 放置角色 | 默认触发条件（`when`） | 原样保留内容 | 压缩 / 摘要方式 | 额外能力 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `pi` | `remember` | `tokens > window - min(16384, window/4)` | 最新约 `min(20000, ...)` tokens 尾部 | `pi-sdk` `compact()` 增量摘要 + 分裂轮次独立摘要 | 累积追踪 `<read-files>` / `<modified-files>` |
| `codex` | `remember` | `tokens > 0.9 * window` | 最近真实 `user` 消息（`≤ 20,000` tokens） | `askInContext` 生成 handoff 摘要（带 `PREFIX`） | 无（纯对话内摘要） |
| `claude-code` | `remember` | `tokens > window - min(33000, window/4)` | 不保留旧消息原文 | `askInContext` 生成 `<analysis>` + 9 节 `<summary>` | 通过 `io.readFile` 重读最近访问的最多 5 个文件 |
| `swe-agent` | `view` | 工具输出条数 `> 5` | 底层历史 100% 保留；视图保留最后 5 条工具输出 | 非 LLM 遮罩：旧 `toolResult` 替换为单行省略提示 | 零额外模型调用（纯投影） |
| `gemini-cli` | `remember` | `tokens > 0.5 * window` | 最新 `30%` 消息估算 token 尾部 | 两阶段 in-context 生成 + 自我核查 `<state_snapshot>` | 自动融合历史快照（anchor instruction） |
| `openhands` | `remember` | `msgs.length > 80` 或 `tokens > 0.9 * window` | 开头前 `4` 条消息 + 尾部窗口/条数预算 | `summarize`（out-of-band）生成 10 字段状态摘要 | 自动折叠上一次摘要防止重复堆积 |
| `plan-execute` | `init` + `view` + `remember` | 首轮规划 + 观测 `> 8` + `pi` 阈值 + 连续 `3` 次工具报错 | 置顶计划 + 最近 8 条输出 + `pi` 尾部 | 组合 `plan` + `maskObservations` + `showPlan` + `piCompact` + `reflectOnErrors` | 闭包保存计划、连续报错注入反思提示 |

---

## 1. `pi`

- **原版机制与源码出处**：来自 `@earendil-works/pi-coding-agent` 的 `packages/coding-agent/src/core/compaction/compaction.ts`。当上下文超过 `contextWindow - reserveTokens`（默认 `reserveTokens = 16384`）时触发 `shouldCompact`；使用 `findCutPoint` 从末尾向前保留约 `keepRecentTokens = 20000` tokens，且切分点绝不落在 `toolResult` 上（防止拆散工具调用与其返回结果）。若切分点落在一轮对话中途（`isSplitTurn`），会对该轮前缀（`turnPrefixMessages`）单独生成摘要再合并；若此前已有摘要（`previousSummary`），则执行增量更新，并在摘要末尾附上 `<read-files>` 与 `<modified-files>` 列表。
- **实现文件**：`src/steps/compaction/pi.ts`、`src/styles/pi.ts`

```ts title="src/styles/pi.ts"
import { agent } from "../agent";
import { piCompact } from "../steps/compaction/pi";

/** pi: near the window limit, summarize everything but the newest ~20k tokens. */
export default agent({ remember: piCompact() });
```

```ts title="src/steps/compaction/pi.ts (核心节选)"
function settings(window: number, o: { reserve?: number; keepRecent?: number }): CompactionSettings {
  const reserveTokens = o.reserve ?? Math.min(DEFAULT_COMPACTION_SETTINGS.reserveTokens, window / 4);
  const keepRecentTokens = o.keepRecent ?? Math.min(DEFAULT_COMPACTION_SETTINGS.keepRecentTokens, (window - reserveTokens) / 2);
  return { enabled: true, reserveTokens, keepRecentTokens };
}
```

- **已知偏差**：
  1. 当实验设置较小 `--window`（如 16K 或 64K）时，固定 `16384` 预留与 `20000` 保留会占满整个窗口，因此按窗口比例做了下界缩放（`window / 4` 与 `(window - reserveTokens) / 2`；在 128K+ 窗口下与原版默认值一致）。
  2. 通过 `summarizerStream(ctx)` 将 `compact()` 内部的流式请求桥接到 `ctx.io.llm`，使其消耗 `fuel`、遵循全局 `--thinking` 设置并支持确定性重放。
  3. 由于 `pi-coding-agent` 未导出内部的 `extractFileOpsFromMessage`，`fileOps()` 在步骤内直接扫描 `read` / `write` / `edit` 工具调用的 `arguments.path` 并合并上一轮摘要中的 `<read-files>` / `<modified-files>` 标签。

---

## 2. `codex`

- **原版机制与源码出处**：来自 `openai/codex` 的 `codex-rs/core/src/compact.rs` 及提示词模板 `codex-rs/core/templates/compact/*.md`。Codex 在达到自动压缩阈值时，向当前对话上下文直接追加 `SUMMARIZATION_PROMPT`（`CONTEXT CHECKPOINT COMPACTION`），要求模型为接手的下一个模型生成交接摘要；随后保留不超过 `COMPACT_USER_MESSAGE_MAX_TOKENS = 20_000` 的近期真实用户消息，并在其后拼上带 `SUMMARY_PREFIX` 前缀的摘要消息作为新历史。若压缩请求本身触发 `ContextWindowExceeded`，原版会循环从头部删去最早的历史项重试。
- **实现文件**：`src/steps/compaction/codex.ts`、`src/styles/codex.ts`

```ts title="src/styles/codex.ts"
import { agent } from "../agent";
import { codexCompact } from "../steps/compaction/codex";

/** Codex: at 90% of the window, keep the real user messages plus a handoff summary. */
export default agent({ remember: codexCompact({ threshold: 0.9 }) });
```

```ts title="src/steps/compaction/codex.ts (核心节选)"
export const codexCompact = ({ threshold = 0.9, userBudget = 20_000 } = {}) => defineCompaction({
  name: "codex",
  when: overWindow(threshold),
  async rewrite(msgs, ctx) {
    const summary = await askInContext(msgs, PROMPT, ctx);
    const realUserMessages = keepLastTokens(msgs.filter((m) => m.role === "user"), userBudget);
    return [...realUserMessages, handoffMessage("codex-summary", `${PREFIX}\n${summary}`, msgs)];
  },
});
```

- **已知偏差**：
  1. 使用 `askInContext` 发起对话内摘要（保留 `tools: true` 以命中前缀 KV cache，同时设置 `toolChoice: "none"` 禁止模型在摘要时调用工具）；遇到上下文溢出时直接降级到 `summarize()`（out-of-band 序列化截断摘要），而非逐条删除头部消息重试。
  2. `keepLastTokens` 以整条 `user` 消息为单位保留，不对单条超长用户消息做内部字符截断，也不注入 Codex 专有的 `WorldState` 环境片段或挂起消息队列。
  3. 交接摘要使用 `handoffMessage("codex-summary", ...)`（`role: "custom"`）写入历史，这样下次压缩时 `m.role === "user"` 过滤器天然只会匹配真实用户输入，不会把旧摘要误当成用户消息保留。

---

## 3. `claude-code`

- **原版机制与出处**：Claude Code 为闭源产品，此处基于其公开的 `/compact` 提示词结构与可观测外部行为做近似复现。Claude Code 在接近上下文窗口上限（预留约 33K tokens 缓冲区）时触发自动压缩：在同一对话上下文中要求模型先在 `<analysis>` 标签内梳理过程，再输出包含 9 个固定章节（Primary Request and Intent、Key Technical Concepts、Files and Code Sections、Errors and fixes、Problem Solving、All user messages、Pending Tasks、Current Work、Optional Next Step）的 `<summary>`；随后清空历史，仅保留续接说明 + 摘要，并自动重新读取压缩前最近访问过的文件当前内容注入新上下文。
- **实现文件**：`src/steps/compaction/claude-code.ts`、`src/styles/claude-code.ts`

```ts title="src/styles/claude-code.ts"
import { agent } from "../agent";
import { claudeCodeCompact } from "../steps/compaction/claude-code";

/** Claude Code: a 9-section summary plus the current contents of recently touched files. */
export default agent({ remember: claudeCodeCompact({ maxFiles: 5 }) });
```

```ts title="src/steps/compaction/claude-code.ts (核心节选)"
export const claudeCodeCompact = ({ maxFiles = 5, fileChars = 20_000 } = {}) => defineCompaction({
  name: "claude-code",
  when: (msgs, ctx) => tokens(msgs) > ctx.window - Math.min(33_000, ctx.window / 4),
  async rewrite(msgs, ctx) {
    const answer = await askInContext(msgs, PROMPT, ctx);
    const summary = extractXmlTag(answer, "summary") ?? answer.replace(/<analysis>[\s\S]*?<\/analysis>/, "").trim();
    const out = [handoffMessage("claude-code-summary", `${CONTINUE}\n${summary}`, msgs)];
    for (const path of recentFiles(msgs).slice(0, maxFiles)) {
      const text = await ctx.io.readFile(path, ctx.signal);
      if (text !== undefined) out.push(handoffMessage("claude-code-file",
        `Note: ${path} was read before the conversation was summarized. Current contents:\n${text.slice(0, fileChars)}`, msgs));
    }
    return out;
  },
});
```

- **已知偏差**：
  1. 由于原版闭源，触发公式 `window - min(33_000, window / 4)`、最多重读 `5` 个文件、单文件截断 `20,000` 字符均为工程近似，9 节提示词也做了精简凝练。
  2. 文件重读通过显式的 `ctx.io.readFile` 能力完成（记录为 `read` 事件并消耗 `fuel`），不会伪造 `read` 工具调用污染工具统计。
  3. 不包含 Claude Code 专有的 `CLAUDE.md` 重新注入或内置 TodoWrite 状态恢复。

---

## 4. `swe-agent`

- **原版机制与源码出处**：来自 `SWE-agent/SWE-agent` 的 `sweagent/agent/history_processors.py` 中的 `LastNObservations`（配置名 `last_n_observations`）。SWE-agent 从不删除或摘要任何历史动作，而是在每轮组装模型请求时运行非破坏性的 History Processor：保留第 1 条观测（在 SWE-agent 中为包含问题描述的 instance template）与最近 `n`（默认 `5`）条环境观测，将其余所有历史观测替换为单行占位符 `"Old environment output: ({n} lines omitted)"`。
- **实现文件**：`src/steps/compaction/mask-observations.ts`、`src/styles/swe-agent.ts`

```ts title="src/styles/swe-agent.ts"
import { agent } from "../agent";
import { maskObservations } from "../steps/compaction/mask-observations";

/** SWE-agent: nothing is ever deleted; the model sees only the last 5 tool outputs. */
export default agent({ view: maskObservations({ keepLast: 5 }) });
```

```ts title="src/steps/compaction/mask-observations.ts"
export const maskObservations = ({ keepLast = 5, keepFirst = 0 } = {}) => defineCompaction({
  name: "mask-observations",
  when: (msgs) => observations(msgs).length > keepFirst + keepLast,
  rewrite(msgs) {
    const obs = observations(msgs);
    const hide = new Set(obs.slice(keepFirst, obs.length - keepLast));
    return msgs.map((m, i) => (hide.has(i) && m.role === "toolResult"
      ? mask(m, `Old environment output: (${textOf(m).split("\n").length} lines omitted)`, msgs)
      : m));
  },
});
```

- **已知偏差**：
  1. 在 `pi-sdk` 消息模型中，初始任务指令是 `role: "user"` 消息而非 `toolResult`，本身永远不会被遮罩，因此默认 `keepFirst = 0` 即精确对应 SWE-agent“保留任务指令 + 最后 5 条工具输出”的行为。
  2. 未实现 SWE-agent 为迁就缓存命中率提供的可选 `polling` 步长参数与 `keep_output` / `remove_output` 标签机制。
  3. 因为 `swe-agent` 只配置了 `view` 而没有破坏性的 `remember`，其推理轨迹与单行占位符仍随轮次线性累积；在极长轨迹下若连遮罩后的骨架都超出物理窗口，无法通过 `remember` 进一步压缩。

---

## 5. `gemini-cli`

- **原版机制与源码出处**：来自 `google-gemini/gemini-cli` 的 `packages/core/src/services/chatCompressionService.ts`（`ChatCompressionService`）。默认在上下文达到窗口的 `50%`（`DEFAULT_COMPRESSION_TOKEN_THRESHOLD = 0.5`）时提前触发压缩：保留最新 `30%` 的对话历史（`COMPRESSION_PRESERVE_THRESHOLD = 0.3`），将较早的 `70%` 压缩为结构化 XML 快照 `<state_snapshot>`（含 `overall_goal`、`active_constraints`、`key_knowledge`、`artifact_trail`、`file_system_state`、`recent_actions`、`task_state` 七个子节点）。若待压缩区间内已存在旧 `<state_snapshot>`，则切换为增量融合指令（anchor instruction）。其标志性设计是**两阶段生成与自检（Two-Pass Probe Verification）**：第一轮先在 scratchpad 推理并生成快照草稿，第二轮把草稿作为模型自身的回复拼回同一段对话后，追问 `"Critically evaluate the <state_snapshot> you just generated..."` 生成最终修正版。
- **实现文件**：`src/steps/compaction/gemini.ts`、`src/styles/gemini-cli.ts`

```ts title="src/styles/gemini-cli.ts"
import { agent } from "../agent";
import { geminiCompact } from "../steps/compaction/gemini";

/** Gemini CLI: at 50% of the window, fold the oldest 70% into a self-verified <state_snapshot>. */
export default agent({ remember: geminiCompact({ threshold: 0.5, preserve: 0.3 }) });
```

```ts title="src/steps/compaction/gemini.ts (核心节选)"
const ask = inContextRequest(old, `${anchor}\n\nFirst, reason in your scratchpad. Then, generate the updated <state_snapshot>.`, ctx, SYSTEM);
if (ctx.overflow) return [handoffMessage(SNAPSHOT, await summarize(old, `${SYSTEM}\n\n${anchor}`, ctx), msgs), ...recent];
const first = await ctx.io.llm(ask, ctx.signal);
const draft = answerText(first, "snapshot");
const verify = inContextRequest([...ask.messages, first], VERIFY, ctx, SYSTEM);
const final = answerText(await ctx.io.llm(verify, ctx.signal), "snapshot");
const snapshot = extractXmlTag(final, "state_snapshot") ?? extractXmlTag(draft, "state_snapshot") ?? draft;
return [handoffMessage(SNAPSHOT, `<state_snapshot>\n${snapshot}\n</state_snapshot>`, msgs), ...recent];
```

- **已知偏差**：
  1. 原版 Gemini CLI 会将压缩请求路由到轻量级辅助模型别名（如 `chat-compression-*-flash-lite`），并在压缩前执行基于反向 token 预算的工具输出落盘截断（`truncateHistoryToBudget`）；本实现为控制单模型实验变量，统一使用当前主模型通过 `ctx.io.llm` 完成两阶段调用，并使用 `pi` 的 `splitByTokens` 在合法切分点划分 70% / 30%。
  2. 原版在新历史开头会插入一对模拟对话（用户发送快照 + 模型回复 `"Got it. Thanks for the additional context!"`），本实现简化为单条 `handoffMessage("gemini-snapshot", ...)` 后接保留的 `recent` 尾部。

---

## 6. `openhands`

- **原版机制与源码出处**：来自 OpenHands SDK 的 `openhands/sdk/context/condenser/llm_summarizing_condenser.py`（`LLMSummarizingCondenser`）。这是一个同时受事件数（`len(view) > max_size`，默认 `240`）和 token 上限（`Reason.TOKENS`）触发的滚动压缩器（`RollingCondenser`）：保护开头的 `keep_first` 个事件，保留不超过窗口一半且不超过 `max_size // 2 - keep_first - 1` 条的尾部事件（对齐在工具调用原子边界 `manipulation_indices` 上），将中间被遗忘的事件（含上一次生成的摘要）序列化后交给**独立的 out-of-band 摘要请求**，输出包含 `USER_CONTEXT`、`TASK_TRACKING`、`COMPLETED`、`PENDING`、`CURRENT_STATE`、`CODE_STATE`、`TESTS`、`CHANGES`、`DEPS`、`VERSION_CONTROL_STATUS` 十个维度的状态摘要。
- **实现文件**：`src/steps/compaction/openhands.ts`、`src/styles/openhands.ts`

```ts title="src/styles/openhands.ts"
import { agent } from "../agent";
import { openhandsCompact } from "../steps/compaction/openhands";

/** OpenHands: keep the first 4 messages and a tail, summarize the middle. */
export default agent({ remember: openhandsCompact({ maxSize: 80, keepFirst: 4 }) });
```

```ts title="src/steps/compaction/openhands.ts (核心节选)"
export const openhandsCompact = ({ maxSize = 80, keepFirst = 4 } = {}) => defineCompaction({
  name: "openhands",
  when: (msgs, ctx) => msgs.length > maxSize || tokens(msgs) > 0.9 * ctx.window,
  async rewrite(msgs, ctx) {
    // The head stops before a previous summary, so that summary is folded into the new one (never kept twice).
    const previous = msgs.findIndex((m) => m.role === "custom" && m.customType === SUMMARY);
    const start = callBoundary(msgs, previous >= 0 ? Math.min(previous, keepFirst) : keepFirst);
    const head = msgs.slice(0, start);
    const [, tail] = splitByTokens(msgs.slice(start), ctx.window / 2 - estimate(head));
    let end = msgs.length - tail.length;
    if (msgs.length > maxSize) end = Math.max(end, callBoundary(msgs, msgs.length - (Math.floor(maxSize / 2) - keepFirst - 1)));
    if (end <= start) return msgs;
    const summary = await summarize(msgs.slice(start, end), PROMPT, ctx);
    return [...head, handoffMessage(SUMMARY, `<summary>\n${summary}\n</summary>`, msgs), ...msgs.slice(end)];
  },
});
```

- **已知偏差**：
  1. OpenHands 的 Event 流粒度比 `pi` 的消息列表更细，因此默认参数从 `max_size = 240, keep_first = 2` 按比例调整为消息级的 `maxSize = 80, keepFirst = 4`，token 触发阈值设为 `0.9 * ctx.window`。
  2. 当第一次压缩因 `callBoundary` 回退将 `openhands-summary` 放在索引 `< keepFirst` 处时，后续压缩显式在旧摘要之前截断 `head`，保证旧摘要一定被卷入新的 `summarize()` 中融合，绝不会在上下文中残留两份摘要。
  3. 溢出恢复直接复用 `summarize()` 的会话序列化截断，未复刻 OpenHands `hard_context_reset` 中按 `0.8` 比例循环缩短单条事件字符串的 5 次重试机制。

---

## 7. `plan-execute`（复合风格示例）与 `truncate` 基线

除了复刻单一产品的 6 种风格外，`src/styles/plan-execute.ts` 展示了如何将多个正交步骤跨角色组合为一个复合智能体：

```ts title="src/styles/plan-execute.ts"
import { agent } from "../agent";
import { plan } from "../steps/init/plan";
import { showPlan } from "../steps/view/show-plan";
import { maskObservations } from "../steps/compaction/mask-observations";
import { piCompact } from "../steps/compaction/pi";
import { reflectOnErrors } from "../steps/remember/reflect-on-errors";

/** Plan first and keep the plan in view; mask old outputs; pi-compact; nudge after 3 tool errors in a row. */
export default agent(() => {
  let current = "";
  return {
    init: plan((p) => (current = p)),
    view: [maskObservations({ keepLast: 8 }), showPlan(() => current)],
    remember: [piCompact(), reflectOnErrors(3)],
  };
});
```

它同时结合了：
- **`init: plan(...)`**：在第一轮行动前先禁用工具生成编号执行计划，存入当次运行的闭包变量 `current`；
- **`view: [maskObservations({ keepLast: 8 }), showPlan(() => current)]`**：对模型遮罩早于最近 8 次的工具输出，并将计划置顶（作为 `custom` 消息且时间戳置为 `1`，既不干扰 `role === "user"` 过滤器，也不破坏后续回复的 `usage` 锚定），同时保持底层 `messages` 完整供摘要器读取——对应 **The Complexity Trap**（arXiv:2508.21433）中的遮罩 + 摘要混合思想；
- **`remember: [piCompact(), reflectOnErrors(3)]`**：达到窗口上限时执行 `pi` 增量摘要；若尾部连续出现 3 次工具执行错误（`isError: true`），自动注入一条 `nudge` 消息提示模型停下反思并修正方案。

此外，`src/steps/compaction/truncate.ts` 提供了零 LLM 调用的破坏性基线 `truncate({ threshold = 0.8, target = 0.5 })`：保留首条任务消息与单条截断说明，按合法切分点直接丢弃最旧的历史消息直到剩余约 `50%` 窗口，适合在自定义 `--program` 中作为纯丢弃式（FIFO）对照基线。
