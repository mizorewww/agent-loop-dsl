---
id: styles
title: 八种内置风格与压缩算子
sidebar_position: 3
---

当对话历史逼近上下文窗口上限时，不同编程智能体产品采取了截然不同的应对思路：有的只遮盖冗长的终端输出，有的在快满时做一次增量摘要，有的在窗口刚过一半时就分两步核验状态快照，还有的在摘要之后重新把硬盘上的最新源码贴回对话。`agent-loop-dsl` 在 `src/styles/` 中内置了八种可运行风格，把这些策略还原在同一套模型与工具底座之上。在逐一查看各风格之前，我们先认识 `src/lib/compaction.ts` 中供所有压缩算子共用的基础词表。

## 压缩算子的公共词表

在 `src/lib/compaction.ts` 中，所有具名压缩步骤都通过 `defineCompaction({ name, when, trigger, rewrite })` 定义。包装器在每次调用时先用 `when(msgs, ctx)` 判断是否需要触发（若主循环正处于物理溢出恢复状态且阶段为 `remember`，则无条件触发）；一旦 `rewrite` 返回了新消息数组，包装器就会计算压缩前后的词元数，并发出一条 `compaction` 事件供日志记录。它还会顺带检查两项非阻塞契约：如果压缩后词元数没有减少，或者没有降到触发线以下留出 5% 窗口余量，就发出 `compaction-violation` 诊断事件，同时原样返回该风格产生的结果。

词元估算与切分边界直接复用了 `pi-sdk` 的底层能力。`tokens(msgs)` 以最近一次真实模型回复里服务端报告的用量（输入加缓存读写）为锚点，结合新增消息的字符长度估算当前总词元数；而 `estimate(msgs)` 只按每条消息自身的文本估算，不依赖历史回复锚点。切分消息历史时不能把模型发出的一条 `toolCall` 和紧随其后的 `toolResult` 硬生生劈成两半，否则下一轮模型接口会因为协议格式不合法直接报错。为此，`splitByTokens(msgs, keepRecentTokens)` 调用 `pi` 的 `findCutPoint`，始终在合法的用户消息或完整助手轮次边界处下刀，返回 `[older, recent]` 两段消息。

当压缩步骤需要让语言模型总结旧对话时，词表提供了两种请求方式：`askInContext` 与 `summarize`。现代模型服务通常带有“提示词缓存”（prompt cache，服务端会缓存前几轮已经算过的消息前缀，命中时延迟更低、计费也便宜得多）。`askInContext` 把总结指令直接追加在原对话末尾，保持原有的系统提示词和工具声明不变，仅通过 `toolChoice: "none"` 禁止模型在总结时调用工具，从而最大化命中提示词缓存；如果原对话已经超出了真实窗口，它会自动退回 `summarize`。`summarize` 则属于带外（out-of-band）调用：它把旧对话序列化成纯文本放进 `<conversation>` 标签，换上独立的摘要系统提示词且不挂任何工具。当调用方通过 `maxTokens` 限制摘要可见长度时，考虑到推理模型在 `thinking: max` 下会把内部思考和可见正文算进同一个输出配额，`summaryOptions` 会为推理模型额外留出 `32,768` 词元的思考余量（`REASONING_HEADROOM`），再在返回后把可见正文精确截断在 `maxTokens` 以内。

```ts
// 用公共词表编写一个最小摘要压缩步骤
import { defineCompaction, pastWindow, splitByTokens, summarize } from "../lib/compaction";
import { handoffMessage } from "../lib/msg";

export const halfSummary = defineCompaction({
  name: "half-summary",
  ...pastWindow(0.8), // 当 tokens(msgs) > 0.8 * ctx.window 时触发
  async rewrite(msgs, ctx) {
    const [old, recent] = splitByTokens(msgs, 0.3 * ctx.window);
    if (old.length === 0) return msgs;
    const text = await summarize(old, "用简短要点总结已完成的修改和待办事项。", ctx, { maxTokens: 2000 });
    return [handoffMessage("summary", text, msgs), ...recent];
  },
});
```

## pi：保留近期上下文的增量摘要

`pi` 风格（`src/styles/pi.ts` 与 `src/steps/compaction/pi.ts`）直接接入了 `@earendil-works/pi-coding-agent` 原生的 `shouldCompact` 与 `compact()` 实现，并通过 `summarizerStream(ctx)` 把它内部发出的摘要请求重定向到 `ctx.io.llm`，使其同样受燃料统计和录制重放管辖。在默认大窗口下，它预留 `reserve = 16,384` 词元的输出空间，并在压缩时保留最近约 `keepRecent = 20,000` 词元的原始对话。如果实验传入的窗口较小，`reserve` 会按 `min(16384, window / 4)` 缩小，`keepRecent` 则按 `min(20000, (window - reserve) / 2)` 同步缩放。

当 `tokens(msgs) > window - reserve` 时，`piCompact` 在保留区边界寻找合法切点，把更早的消息交给 `compact()` 生成结构化摘要，并以 `role: "compactionSummary"` 放在新历史开头。如果切点恰好落在一个超长单轮的中间（`isSplitTurn`），它会把该轮前半段单独做一份前缀摘要再合并；如果历史开头已经有上一轮留下的 `compactionSummary`，新摘要会在旧摘要基础上做增量更新，避免反复丢失早期背景。为了防止压缩后丢失文件脉络，它还会扫描被压缩消息中 `read`、`edit`、`write` 调用过的文件路径（含代码模式脚本里的字面量路径），把 `<read-files>` 和 `<modified-files>` 列表一路继承下去。

```ts
// src/styles/pi.ts
import { agent } from "../agent";
import { piCompact } from "../steps/compaction/pi";

export default agent({ remember: piCompact() });
```

## codex：90% 阈值下的上下文内交接单

`codex` 风格（`src/styles/codex.ts` 与 `src/steps/compaction/codex.ts`）复现了 OpenAI Codex CLI 的检查点交接策略。它的触发线设得比较晚，默认在上下文超过窗口 90%（`threshold = 0.9`）时才执行压缩。触发后，它调用 `askInContext` 在原对话末尾附上 Codex 的检查点提示词，请模型为“即将接手同一任务的另一个语言模型”写一份包含当前进展、关键决策、约束条件与下一步计划的交接摘要。

生成摘要之后，`codexCompact` 会丢弃全部助手回复与工具调用对，只从历史里筛出真实的用户消息（`m.role === "user"`，跳过系统后期插入的自定义消息），并在 `userBudget = 20,000` 词元预算内保留最近的用户指令。最终写回的新历史只包含这些真实用户消息，外加一条带固定引导前缀的 `codex-summary` 交接消息。这种做法压缩率很高，每次压缩后对话几乎回到全新起步的干净状态，代价是近期工具输出里的精确行号如果没被写进摘要就需要重新读取。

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

`claude-code` 风格（`src/styles/claude-code.ts` 与 `src/steps/compaction/claude-code.ts`）在词元数超过 `window - min(33_000, window / 4)` 时触发压缩。它同样使用 `askInContext` 请求模型，提示词要求模型先在 `<analysis>` 标签里梳理过程，再在 `<summary>` 标签里按九个固定小节写出总结（覆盖用户意图、涉及文件与代码片段、报错修复经过以及待办步骤）。代码随后提取 `<summary>` 标签内部的正文，剥离供模型打草稿的 `<analysis>` 部分，减少无谓的上下文占用。

与其他摘要风格相比，`claude-code` 多做了一件专门针对编程任务的补偿动作：重读文件。模型在写摘要时很容易把几十行代码细节概括成一句话，导致压缩后下一轮编辑文件时行号或上下文对不上。为此，`claudeCodeCompact` 会倒序找出压缩前最近通过文件工具触碰过的最多 `maxFiles = 5` 个不重复文件路径，通过宿主能力 `ctx.io.readFile` 直接从当前磁盘读取它们的最新内容（每个文件最多截取 `fileChars = 20,000` 个字符），附在摘要后面一并交给下一轮模型。这也正是 `World` 接口专门保留 `readFile` 能力的原因。

```ts
// src/styles/claude-code.ts
import { agent } from "../agent";
import { claudeCodeCompact } from "../steps/compaction/claude-code";

export default agent({ remember: claudeCodeCompact({ maxFiles: 5 }) });
```

## gemini-cli：过半触发与两步自校验快照

`gemini-cli` 风格（`src/styles/gemini-cli.ts` 与 `src/steps/compaction/gemini.ts`）在窗口刚过一半（`threshold = 0.5`）时就早早启动压缩。它用 `estimate(msgs)` 估算单条消息体积，保留最新 30%（`preserve = 0.3`）的原始对话不动，把最老的 70% 压缩成一段结构化的 `<state_snapshot>` XML 快照（内含总目标、生效约束、关键知识、文件轨迹、文件系统状态、近期动作和任务状态七个子标签）。如果被压缩的前缀里已经包含上一轮生成的 `<state_snapshot>`，提示词会要求模型把旧快照里仍然有效的信息合并进新快照。

为了降低单次摘要漏掉关键约束或文件路径的风险，`geminiCompact` 在正常窗口内采用“起草加自检”两步调用。第一步调用 `ctx.io.llm` 让模型先思考并起草初版快照；第二步把初版回复拼在同一个请求后面继续追问，要求模型严格审视刚才的草稿是否遗漏了技术细节、文件路径或工具结果，并输出最终修正版 `<state_snapshot>`。只有在已经发生上下文溢出的紧急分支下，它才会退回单次带外 `summarize` 调用，确保压缩本身不会再次撑爆窗口。

```ts
// src/styles/gemini-cli.ts
import { agent } from "../agent";
import { geminiCompact } from "../steps/compaction/gemini";

export default agent({ remember: geminiCompact({ threshold: 0.5, preserve: 0.3 }) });
```

## swe-agent 与 truncate：不调模型的确定性基线

前面四种风格每次压缩都要额外调用一到两次语言模型，既消耗时间和费用，又可能因为模型摘要写得含糊而丢失事实。`swe-agent` 风格（`src/styles/swe-agent.ts` 与 `src/steps/compaction/mask-observations.ts`）走了一条完全不依赖模型总结的路线：它把 `maskObservations({ keepLast: 5 })` 放在 `view` 角色里，而把 `remember` 留空。每当历史中的工具返回结果（`role === "toolResult"`）超过五条时，更早的工具输出在本轮视图里都会被替换成一行简短占位符 `Old environment output: (N lines omitted)`，模型自己的推理和工具调用参数则全部保留。这种做法速度极快且完整保留原始底稿，不过由于每推进一轮都会改动早期某条消息的内容，服务端提示词缓存的命中率通常会低于只在接近满窗时才改写一次历史的摘要风格。

除了上述产品风格，`src/steps/compaction/truncate.ts` 还提供了一个同样不调用模型的确定性截断算子 `truncate({ threshold = 0.8, target = 0.5 })`，常用于对照实验。当历史超过窗口 80% 时，它固定保留第一条用户任务消息，插入一行提示说明早期消息已被丢弃，并只留下最近约 50% 窗口大小的消息。由于切分同样走 `splitByTokens`，任何工具调用都不会与它的返回结果断开，截断后的消息序列可以直接发给下一轮模型。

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

其余三种内置风格展示了如何把不同维度的步骤自由拼装在一起。`plan-execute`（`src/styles/plan-execute.ts`）同时用到了三个阶段：任务开始前，它通过 `init: plan(...)` 让模型先列出一份不调工具的编号计划。每轮思考前，它通过 `view: [maskObservations({ keepLast: 8 }), showPlan(() => current)]` 遮盖八步以前的工具输出，并把计划固定在上下文开头。每轮结束后，它再通过 `remember: [piCompact(), reflectOnErrors(3)]` 执行 `pi` 增量压缩，并在连续三次工具报错时追加一条要求停下来反思并修正计划的提示。

最后两种内置风格 `pi-codemode`（`src/styles/pi-codemode.ts`）与 `swe-agent-codemode`（`src/styles/swe-agent-codemode.ts`）分别保持 `pi` 的历史摘要和 `swe-agent` 的视图遮盖不变，只把工具暴露方式切换为 `tools: codemode({ mode: "only" })`。在这两种风格下，模型统一通过编写沙箱 JavaScript 脚本来调用 `bash`、`read`、`edit` 和 `write` 并自行筛选输出（详见下一页[代码模式](./codemode.md)）。全部八种内置风格都导出为统一的 `Program` 类型，因此可以通过相同的 `--window`、`--tools` 与 `--bounded` 参数在单任务或基准测试中直接互换。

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
