---
id: styles
title: 八种内置风格与压缩算子
sidebar_position: 3
---

当对话历史接近上下文窗口上限时，不同编程智能体产品采取了不同的压缩策略。有的产品只遮盖较早的终端输出，有的在窗口快满时生成增量摘要。还有的产品在窗口过半时分两步校验快照，或在摘要后重读磁盘上的源码。`agent-loop-dsl` 在 `src/styles/` 下内置了八种风格，在同一套底座上对比这些做法。

## 压缩算子的公共函数库（src/lib/compaction.ts）

所有具名压缩步骤都由 `src/lib/compaction.ts` 中的 `defineCompaction` 包装生成。平时每次调用时，包装器先用 `when(msgs, ctx)` 判断是否达到触发条件。如果主循环正在 `remember` 阶段恢复上下文溢出，包装器则会跳过 `when` 直接触发。只要内部 `rewrite` 返回了新数组（或中途报错），包装器就会发出一条 `compaction` 事件记录前后词元数。

每当压缩被触发（包括未找到切分点或报错而原样返回输入的情况），包装器还会检查两项后置契约。第一项是 `"no-shrink"`：若仅按消息估算的词元数满足 `messageTokens(after) >= messageTokens(before)`，就记录未缩减。此外，`overhead(before)` 表示上一轮服务端用量报告中除消息外的系统提示词与工具定义开销。第二项 `"thrash"` 针对带词元触发线 `trigger` 的算子：若 `messageTokens(after) + overhead(before) >= trigger - 0.05 * window`，就发出抖动违约事件。这两项检查都不修改返回值，让各内置风格保持原生行为并如实留下日志。

词元统计与切分点计算直接调用 `pi-sdk` 的函数。`tokens(msgs)` 以最近一次有效回复的服务端用量为基准，加上新消息估算值，`messageTokens(msgs)` 则采用相同的 `chars / 3.5` 比例但不参考服务端用量。`estimate(msgs)` 采用 `pi-coding-agent` 的 `chars / 4` 比例累加消息长度，与 `splitByTokens` 和 `keepLastTokens` 使用同一标尺。

切分历史时不能把一条 `toolCall` 和对应的 `toolResult` 拆开，否则模型接口会拒绝下一轮请求。`splitByTokens` 封装了 `pi` 的 `findCutPoint`，始终在合法的用户或助手消息边界切分并返回 `[older, recent]`。插入摘要文本时则使用 `src/lib/msg.ts` 的 `handoffMessage`，生成一条不会被误判为真实用户提问（`role === "user"`）的自定义消息。

需要让模型生成摘要时，函数库提供 `askInContext` 与 `summarize` 两个辅助函数。多数模型服务提供“提示词缓存”（prompt cache）：若新请求与上一轮共享相同前缀，服务端会直接复用缓存以降低延迟和单价。`askInContext` 把摘要指令直接追加在当前对话末尾，保留原系统提示词和工具定义，并用 `toolChoice: "none"` 禁用工具以命中缓存。若对话已发生上下文溢出，它会自动回退到 `summarize`。

`summarize` 发起独立的带外请求，把旧对话放进 `<conversation>` 标签且不挂工具。调用方还可传入 `maxTokens` 限制可见摘要长度。兼容 OpenAI 的接口把推理模型的内部思考与可见文本算进同一个 `max_tokens` 配额。因此当推理模型启用思考时，`summaryOptions` 会额外加上 `32,768` 词元余量（不超过模型上限），返回后再截断可见文本。

```ts
// 用公共函数编写一个摘要压缩步骤
import { defineCompaction, pastWindow, splitByTokens, summarize } from "../lib/compaction";
import { handoffMessage } from "../lib/msg";

export const halfSummary = defineCompaction({
  name: "half-summary",
  ...pastWindow(0.8), // 当 tokens(msgs) > 0.8 * ctx.window 时触发
  async rewrite(msgs, ctx) {
    const [old, recent] = splitByTokens(msgs, 0.3 * ctx.window);
    if (old.length === 0) return msgs;
    const text = await summarize(old, "用简短要点列出已完成的修改和剩余事项。", ctx, { maxTokens: 2000 });
    return [handoffMessage("summary", text, msgs), ...recent];
  },
});
```

## pi：保留近期上下文的增量摘要

`pi` 风格实现在 `src/styles/pi.ts` 与 `src/steps/compaction/pi.ts` 中。它直接调用 `pi-coding-agent` 原生的 `shouldCompact` 与 `compact()` 函数。内部摘要请求通过 `summarizerStream(ctx)` 转发到 `ctx.io.llm`，同样计入燃料与重放日志。在大窗口下它默认预留 `reserve = 16,384` 词元并保留约 `keepRecent = 20,000` 词元原文，在小窗口下则按比例自动缩小两者。

当 `tokens(msgs) > window - reserve` 时，`piCompact` 在保留区边界切分，把旧消息总结成 `compactionSummary` 放在开头。若切分点落在超长单轮内部（`isSplitTurn`），它会先单独总结该轮前半段再合并。若开头已有上一轮的 `compactionSummary`，新摘要会在旧摘要上做增量更新。同时它还会扫描旧消息与脚本中的字面量文件路径，把 `<read-files>` 和 `<modified-files>` 清单延续下去。

```ts
// src/styles/pi.ts
import { agent } from "../agent";
import { piCompact } from "../steps/compaction/pi";

export default agent({ remember: piCompact() });
```

## codex：90% 阈值下的上下文内交接摘要

`codex` 风格位于 `src/styles/codex.ts` 与 `src/steps/compaction/codex.ts`，还原了 OpenAI Codex CLI 的检查点压缩。它的触发时机较晚，默认等 `tokens(msgs)` 超过窗口的 90%（`threshold = 0.9`）才启动。触发后，它用 `askInContext` 发送检查点提示词，请模型写一份包含当前进展、决策、约束与下一步计划的交接摘要。

拿到摘要后，`codexCompact` 会删掉历史里所有的助手回复与工具调用结果。它只筛出真实用户消息（`m.role === "user"`），在 `20,000` 词元预算内保留最近的用户输入，并在末尾附上带引导前缀的 `codex-summary` 消息。这种做法一次能腾出大量窗口空间。如果近期工具输出里的具体行号没有写进摘要，模型在后续轮次重新读取文件即可。

```ts
// src/steps/compaction/codex.ts 核心逻辑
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

## claude-code：九段式摘要加最近文件重读

`claude-code` 风格位于 `src/styles/claude-code.ts` 与 `src/steps/compaction/claude-code.ts`。它在词元数超过 `window - min(33_000, window / 4)` 时触发压缩。步骤通过 `askInContext` 发送精简版 `/compact` 提示词，让模型先在 `<analysis>` 中分析，再按九个小节写出 `<summary>`。代码随后只提取 `<summary>` 正文，丢弃 `<analysis>` 草稿以节省窗口空间。

写完摘要后，`claude-code` 会主动重读近期访问过的文件。自然语言摘要常把多行代码概括成一句话，容易导致下一轮精确编辑匹配失败。因此 `claudeCodeCompact` 倒序找出最近通过文件工具触碰过的最多 5 个不重复路径。它用 `ctx.io.readFile` 读取各文件最多 20,000 个字符附在摘要后面，这也是 `World` 提供 `readFile` 的原因。

```ts
// src/styles/claude-code.ts
import { agent } from "../agent";
import { claudeCodeCompact } from "../steps/compaction/claude-code";

export default agent({ remember: claudeCodeCompact({ maxFiles: 5 }) });
```

## gemini-cli：50% 阈值与两步自检快照

`gemini-cli` 风格位于 `src/styles/gemini-cli.ts` 与 `src/steps/compaction/gemini.ts`。它在 `tokens(msgs)` 超过窗口 50%（`threshold = 0.5`）时就会触发压缩。步骤按 `estimate(msgs)` 保留最新 30% 的对话，把最旧的 70% 压成 `<state_snapshot>` XML 快照。快照包含总目标、当前约束、关键知识、文件轨迹和任务状态等七个子标签，若旧消息中已有快照还会要求模型合并有效信息。

为了减少遗漏文件路径或约束条件，`geminiCompact` 默认分两步调用模型。第一步让模型先推理并起草初版 `<state_snapshot>`。第二步把初版回复留在对话中继续追问，要求模型核对遗漏并输出修正后的 `<state_snapshot>`。若压缩前已处于上下文溢出或第一步溢出，则退回单次带外 `summarize`，而第二步溢出时则保留第一步草稿。

```ts
// src/styles/gemini-cli.ts
import { agent } from "../agent";
import { geminiCompact } from "../steps/compaction/gemini";

export default agent({ remember: geminiCompact({ threshold: 0.5, preserve: 0.3 }) });
```

## swe-agent 与 truncate：不调用模型的确定性基线

前面四种风格每次压缩都要调用一到两次模型，既有额外开销，也可能因摘要含糊而丢失细节。`swe-agent` 风格（位于 `src/styles/swe-agent.ts`）完全不调用模型做摘要。它只在 `view` 中放入 `maskObservations({ keepLast: 5 })`，并把 `remember` 留空。每当工具结果超过五条，当轮视图就把更早的工具输出替换成单行省略提示，同时保留全部助手推理与工具参数。由于每过一轮被遮盖的位置都会后移并改变提示词前缀，它的缓存命中率通常低于临近满窗才压缩的摘要风格。

除产品风格外，`src/steps/compaction/truncate.ts` 还提供了确定性的 `remember` 基线 `truncate({ threshold = 0.8, target = 0.5 })`。它同样不发起任何模型调用。当历史超过窗口 80% 时，它保留首条任务消息和一行截断说明，只留下最近约 50% 窗口的对话。切分同样走 `splitByTokens`，保证工具调用与返回结果始终成对出现。

```ts
// src/steps/compaction/mask-observations.ts 核心逻辑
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

## 组合风格与代码模式变体（plan-execute、pi-codemode、swe-agent-codemode）

其余三种内置风格演示了跨阶段与跨工具模式的组合。`plan-execute`（`src/styles/plan-execute.ts`）在首轮前用 `init: plan(...)` 让模型先写一份编号计划。每轮思考前，`view` 遮盖八步前的工具输出，并通过 `showPlan` 把计划固定在顶部。每轮结束后，`remember` 依次执行 `piCompact()` 和 `reflectOnErrors(3)`，在连续三次工具报错时提示模型暂停并修改计划。

最后两种风格是 `pi-codemode` 和 `swe-agent-codemode`，分别位于 `src/styles/` 下的同名文件。它们各自保留 `pi` 的增量摘要与 `swe-agent` 的视图遮盖，同时把工具配置改为 `codemode({ mode: "only" })`。在这两种风格下，模型统一编写沙箱 JavaScript 脚本来调用四个基础工具（详见下一页[代码模式](./codemode.md)）。全部八种风格都具有相同的 `Program` 类型，可在命令行与容器评测中直接互换。

```ts
// src/styles/pi-codemode.ts 与 src/styles/swe-agent-codemode.ts
export const piCodemode = agent({ tools: codemode({ mode: "only" }), remember: piCompact() });
export const sweAgentCodemode = agent({ tools: codemode({ mode: "only" }), view: maskObservations({ keepLast: 5 }) });
```

| 风格 / 算子 | 所在阶段 | 触发条件 | 每次压缩的额外模型调用 | 压缩后保留的内容 |
| :--- | :--- | :--- | :--- | :--- |
| `pi` | `remember` | `tokens > window - min(16384, window/4)` | 1 次（切分超长单轮时 2 次） | 增量摘要 + 文件清单 + 最近约 `20k` 词元对话 |
| `codex` | `remember` | `tokens > 0.9 * window` | 1 次（`askInContext`） | 最近 `20k` 词元内的真实用户消息 + 交接摘要 |
| `claude-code` | `remember` | `tokens > window - min(33000, window/4)` | 1 次（`askInContext`，外加最多 5 次 `readFile`） | 九段式摘要 + 最多 5 个近期文件的当前内容（各限 2 万字符） |
| `gemini-cli` | `remember` | `tokens > 0.5 * window` | 2 次（起草 + 自检；溢出时退回 1 次） | `<state_snapshot>` XML 快照 + 最近约 30% 对话 |
| `swe-agent` | `view` | 工具结果数 `> 5` | 0 次 | 完整底稿保留；当轮视图仅显示最近 5 条工具全文 |
| `plan-execute` | `init` + `view` + `remember` | 首轮规划；视图 `> 8` 条结果；`pi` 阈值或连续 3 次工具报错 | 首轮 1 次规划；`pi` 压缩时 1 到 2 次 | 置顶计划 + 最近 8 条工具输出 + `pi` 摘要 + 报错反思提示 |
| `pi-codemode` | `remember`（配 `codemode-only`） | 同 `pi` | 同 `pi` | 同 `pi`（工具调用均封装为脚本调用对） |
| `swe-agent-codemode` | `view`（配 `codemode-only`） | 同 `swe-agent` | 0 次 | 同 `swe-agent`（遮盖旧的脚本输出） |
| `truncate`（算子） | 通常放 `remember` | `tokens > 0.8 * window` | 0 次 | 首条任务消息 + 截断说明 + 最近约 `0.5 * window` 对话 |
