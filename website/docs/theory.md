---
id: theory
slug: /theory
title: 理论边界与契约
description: agent-loop-dsl 能保证什么、静态分析为什么无法判定停机，以及运行时契约与 bounded() 如何约束上下文体积。
---

`agent-loop-dsl` 使用完整的 TypeScript 表达 agent loop，通过宿主侧的 `guard()` 在运行时隔离外部能力边界，并用 `bounded()` 这类库级组合子为 context compaction 提供可证明的单步体积上界：

```ts
import { agent, bounded, codexCompact } from "./src/dsl";

// 每当 codexCompact 触发时，只要 messageTokens([task, note]) + overhead <= 0.6 * window，
// 就有 messageTokens(out) + overhead <= 0.6 * window。
export default agent({
  remember: bounded(codexCompact({ threshold: 0.9 }), { limit: 0.6 }),
});
```

## 用能力边界替代受限语法

项目早期原型曾尝试设计一门只允许有界循环的受限 AST 小语言，随后放弃了这一路线：受限语法很难自然地写出真实的 loop 改写，例如派生子 agent、`bestOfTwo` 采样择优、在 `stop` 闭包里保存验证状态，或在运行中途切换 style。

`agent-loop-dsl` 的安全性来自**能力隔离（capabilities）**，表达力则来自完整的 TypeScript：

- `Program` 只能通过 `run.io`（`llm`、`tool`、`readFile`、`script`）接触外部世界。
- 宿主侧的 `guard()` 包裹 `io`，统一执行 fuel 扣减、`IOLog` 录制、确定性回放与事件分发。
- 评测验证器（如 Harbor 容器外的 verifier）独立于 `io` 之外，候选程序无法读取或篡改评分逻辑。
- 因为 `Program = (task, run) => Promise<Result>`，所有 style 都能在同一个 `run.io` 上像普通异步函数一样组合调用（见[改写 Loop](./changing-the-loop)）。

**规划中（尚未实现）：运行期自我改写（Self-modification）。** 后续计划在宿主侧增加 `proposeProgram(source)` 能力：先运行 `tsc` 类型检查（失败时把诊断信息作为错误结果返回给模型），仅在任务之间或轮次边界安全替换程序，并基于已录制的 `IOLog` 做回放对比验收，同时将预算与评分器始终留在宿主侧。

## 为什么静态分析无法判定停机

在 TypeScript 这样的图灵完备语言中，不存在能够对任意 agent 程序判定“是否必然停机”、“最多调用 `N` 次 `io.llm`”或“总会成功压缩”的通用静态分析器（Turing, 1936; Rice, 1953）。

对于编程 agent，即便只看最朴素的五步循环，也存在一个更直接的障碍：

```ts
for (let turn = 1; ; turn++) {
  const reply = await r.think(await r.view(messages, ctx), ctx);
  const results = await r.act(reply, ctx);
  if (r.stop({ reply, results, messages, turn })) return;
}
```

`noToolCalls(reply)` 何时为真取决于外部语言模型的输出。把语言模型看作任意预言机（oracle）：面对一个每轮都返回工具调用的对抗性预言机，上述循环永远不会结束。因此，任何只看程序源码的**可靠（sound）**静态分析器都只能给出“可能不停机”的结论。停机性是 `程序 × 模型 × 环境` 三者共同决定的性质，并非程序文本单独具备的性质。

回顾程序语言领域通往静态停机保证的三条经典路径，每一条最终都等价于把步数计数器写进语法：

- **受限全函数语言**：原始递归的 LOOP 语言（Meyer & Ritchie, 1967）、全函数式编程（Turner, 2004）、Coq/Agda 的结构递归，以及 λA 中的有界不动点 `fix_n`，都是通过强制要求语法上给出有限步数 `n` 来换取停机（即把运行时的 fuel 搬进了语法，只能保证走完有限步，并不保证任务做完）。
- **可靠但不完备的停机证明器**：排位函数（Floyd, 1967）、规模变化停机分析（Lee, Jones, & Ben-Amram, 2001）与 Terminator/T2（Cook, Podelski, & Rybalchenko, 2006）都要求程序状态中存在良基递减量。由于 agent loop 的退出条件由外部模型输出决定，除非显式引入步数计数器，否则状态里不存在递减量，证明器对真实 agent loop 只能回答“未知”。
- **摊还资源类型系统**：如自动摊还资源分析 RAML（Hoffmann et al.）同样依赖静态有界的循环结构，无法为预言机驱动的循环推导有限上界。

因此，“静态保证一定停机”与“一直工作到任务完成”不可兼得：要么在语法里硬写步数上限，要么把预算控制放在宿主运行时策略中。

## 从 `fuel` 走向宿主策略层

在当前版本中，`guard()` 使用 **`fuel`**（默认 `3000`）作为运行时硬上限：每次调用 `llm`、`tool`、`readFile`、`script` 或脚本内的嵌套工具各消耗 1 单位 fuel；耗尽时抛出 `OutOfFuel`（退出码 `2`），并立即关闭正在运行的 QuickJS 沙箱。

单纯按调用次数计数的 fuel 较为粗糙：交互式用户本来就有 `Ctrl-C`（`AbortSignal`），基准测试本身带有单题超时，而把一次满额推理的 `llm` 请求与一次 `ls` 都算作 1 单位也不够精细。真正核心的不变量是**所有外部副作用都必须经过宿主控制的 `guard()`**。

**规划演进（尚未实现）**：将固定 `fuel` 推广为宿主可配置的 `Budget` 策略层（支持按费用、token 数、挂钟时间与调用次数计量）。交互式运行默认不设硬杀上限，超额时可暂停询问用户并利用 `IOLog` 检查点恢复续跑；基准评测直接对齐官方超时；只有在无人值守的自动搜索与自我改写场景下，才对每个候选程序施加严格的硬性预算上限。

## 静态分析真正能做的事：守卫性（Guardedness）

相比静态停机，对用户更有用的性质是**可控性（controllability）**：每一次循环迭代都可观测、可中断、可计入预算。

借鉴余归纳法中的生产性（productivity）与受卫递归（Nakano, 2000），我们可以要求程序满足**守卫性（guardedness）**：每条循环体与递归路径在回到起点前至少执行一次 `io` 调用。这一条件正好补上了能力隔离的唯一缺口：像 `while (true) {}` 这样完全不调 `io` 的纯计算死循环永远不会进入 `guard()`。

| 机制 | 当前状态 | 检查或执行的内容 |
| :--- | :--- | :--- |
| **宿主 `guard()`** | 已实现 | Fuel 上限（`OutOfFuel`）、`AbortSignal` 中断、确定性 `IOLog` 录制与回放、结构化事件。 |
| **AST 守卫性与成本形状静态检查** | 规划中 | 可靠但不完备的静态告警：标记不含 `io` 调用的循环/递归路径，以及单轮成倍放大调用次数的结构（如 `bestOfTwo`）。 |
| **Worker 看门狗线程** | 规划中 | 宿主侧挂钟超时兜底，用于强行终止未受卫的纯同步死循环。 |

## Compaction 契约与 `bounded()`

在 `src/loop.ts` 中，只有真实窗口溢出后的恢复分支会强制要求体积缩小（若 `messageTokens(compacted) >= messageTokens(messages)` 或连续溢出超过 2 次，则返回 `reason: "context_overflow"`）。在常规 `remember` 路径上，内置忠实 style 即使没有缩小上下文也不会被拦截，因为这些失灵情况本身就是值得报告的实测现象：

- **`pi`**：当最新一轮本身就超过 `keepRecent` 时，`findCutPoint` 可能几乎无法裁剪（在一次 16K 窗口实跑中，`pi` 面对 `12.3K` 触发线仅从 `12.7K` 压到 `11.9K`，导致下一轮立刻再次抖动触发）。
- **`claude-code`**：通过 `io.readFile` 重读最多 5 个各 `20_000` 字符的文件，在小窗口下重读后的总体积可能反超压缩前。
- **`swe-agent`**：`maskObservations({ keepLast: 5 })` 始终保留最近 5 条完整输出，仅这 5 条大输出就可能超过紧凑窗口（在 `pilot-v2` 的 `64K` 窗口下曾达到 `107K` token，由此衍生出 [`swe-agent-bounded`](./styles#swe-agent-bounded)）。
- **未加输出上限的模型摘要**：未设置 `maxTokens` 的摘要请求可能生成过长文本。

不同于无法静态判定的停机问题，“压缩后上下文是否变小”是一个只需在单步运行后花 `O(msgs.length)` 时间即可检验的后置条件。`defineCompaction` 在每次触发时自动检验两条契约，仅发出 `compaction-violation` 事件而不改动结果：

1. **`no-shrink`**：`messageTokens(after) >= messageTokens(before)`。
2. **`thrash`**：`messageTokens(after) + overhead(before) >= trigger - δ`（其中 `δ = margin * window`，默认 `5%` 窗口宽度；仅对带有 token `trigger` 的 step 检查）。

单个确定性 step 本身也满足局部静态上界：`mask` 在占位符短于原输出时单调不增；`truncate` 的输出不超过 `task + note + target * window`；带 `{ maxTokens }` 的 `summarize` 与 `askInContext` 将可见摘要文本严格限制在 `maxTokens` 以内。

### `bounded()` 上界命题

记 `pinned` 为本次运行的初始任务消息（`ctx.task` 或首条用户消息），`note` 为 `keepNewest` 插入的单行提示标记，`overhead = overhead(input)`（即最近一次服务端回复锚定的 `tokens(input)` 与纯消息估算 `messageTokens(input)` 之差）。

> **命题。** 若 `messageTokens([...pinned, note]) + overhead <= limit`，则对**任意** `Rewrite` 函数 `r`（无论是模型摘要、自定义代码、未缩小的改写还是抛出非致命异常的改写），在 `r` 触发压缩的每一轮上均有：
>
> `messageTokens(bounded(r, { limit })(msgs)) + overhead <= limit`

**证明梗概**：仅当 `messageTokens(out) + overhead <= limit` 时，`bounded()` 才保留 `r` 的输出；否则它在 `r` 的原始输入上以 `limit - overhead` 为预算调用 `keepNewest`。由于 `note` 的时间戳通过 `stampAfter` 排在所有已有消息之后，候选列表不再受旧回复用量锚定，满足 `tokens(candidate) === messageTokens(candidate)`。因此无论是保留完整轮次后缀还是由 `newestTurnCut` 二分截断单轮工具输出，选出的结果都满足 `messageTokens(fixed) <= limit - overhead`；极端情况下退回 `[...pinned, note]`，由前提知其同样不超过 `limit`。

**适用边界**：

- 仅约束 `r` 实际触发了压缩的轮次（内层未触发时 `bounded()` 不会主动压缩）。
- 使用 `pi-ai` 的估算标尺（`messageTokens` 加上当轮观测到的 `overhead`），与下一轮服务端真实分词器计数可能存在细微偏差。
- 若初始任务过长导致 `[...pinned, note]` 本身已超过 `limit`（或传入的自定义 `Fallback` 未遵守预算），`bounded-fallback` 事件会标记 `exceeded: true`。
- 只保证压缩后的 token 数量上界，不保证摘要质量或任务最终通过率。

## 系统保证与非保证一览

| 性质 | 是否保证 | 实现方式 |
| :--- | :--- | :--- |
| **外部副作用的能力隔离** | 保证 | 所有模型、工具、文件重读与脚本调用均强制经过 `guard()`。 |
| **确定性前缀回放** | 保证 | `IOLog` 请求比对 + `stampAfter` 确定性时间戳 + `io.script` 原子回放。 |
| **压缩后上下文体积上界** | 保证（可选开启） | 使用 `bounded(r, { limit })`，前提为 `messageTokens([task, note]) + overhead <= limit`。 |
| **契约违约可观测** | 保证 | `defineCompaction` 每次触发均检验并记录 `compaction-violation`（`no-shrink`、`thrash`）。 |
| **任意循环的静态停机证明** | 不保证 | 不可判定且依赖外部模型输出；在运行时由 `fuel`、`AbortSignal` 与容器超时约束。 |
| **摘要质量或任务通过率** | 不保证 | 需通过基准实验实测检验（见[实验设计与进展](./running-and-experiments)）。 |
