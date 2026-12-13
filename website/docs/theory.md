---
id: theory
slug: /theory
title: 理论边界与契约
description: agent-loop-dsl 实际能保证什么、不能保证什么，静态分析为什么无法判定停机，以及 bounded() 如何约束单步压缩体积。
---

`agent-loop-dsl` 直接用普通 TypeScript 编写 agent loop（`Program = (task, run) => Promise<Result>`）。按约定把模型和工具调用放到 `run.io` 上后，宿主侧的 `guard()` 可以做调用计数（`fuel`）、录制与前缀回放、以及事件记录；库里的组合函数（如 `bounded()`）则能在运行时给单步压缩加上体积上界：

```ts
import { bounded, codexCompact, type Rewrite } from "./src/dsl";

// 每当 codexCompact 触发时，只要 messageTokens([...pinned, note]) + overhead <= 0.6 * window，
// 就有 messageTokens(out) + overhead <= 0.6 * window。
const compact: Rewrite = bounded(codexCompact({ threshold: 0.9 }), { limit: 0.6 });
// 可在自己的 Program 循环里直接调用 `messages = await compact(messages, ctx)`，
// 或作为快捷写法传给 `agent({ remember: compact })`。
```

## 用显式 IO 替代受限语法

项目早期原型曾尝试设计一门只允许有界循环的受限 AST 小语言，随后放弃了这一路线：受限语法很难自然地写出真实的 loop 改写，例如派生子 agent、`bestOfTwo` 采样择优、在结束前先跑一遍测试验证，或在运行中途切换策略。

`agent-loop-dsl` 选择直接保留完整的 TypeScript，并把外部调用显式收口到 `run.io`：

- **显式 IO 约定**：内置 style 和辅助函数都通过 `run.io`（`llm`、`tool`、`readFile`、`script`）访问模型与工具；`Program` 只是普通异步函数 `(task, run) => Promise<Result>`，可以直接用变量、循环和分支组合多个阶段或调用其他 `Program`（见[改写 Loop](./changing-the-loop)）。`agent(spec)` 只是按常见五步循环组装 `Program` 的可选快捷方式。
- **`guard()` 实际做的事**：包裹底层 `World`，给 `llm`、`tool`、`readFile`、`script`（及脚本里的嵌套 `tool`）计量 `fuel`，录制 `IOLog`，在匹配已完成前缀期间直接返回录制结果，并向事件流发出类型化事件。注意 `io.emit` **不消耗 fuel**。
- **`guard()` 不做的事（重要边界）**：
  - **`--program` 是受信任的 TypeScript 代码，不是沙箱**：`dslh --program` 直接在宿主 Bun 进程里 `import()` 该文件。TypeScript 运行时不会阻止程序直接调用 `node:fs`、`fetch`、`Bun.spawn` 或读取环境变量。（只有模型在 `codemode` 下生成的 JS 脚本运行在 QuickJS Wasm 沙箱内，且这些脚本仍可调用暴露给它们的工具。）
  - **不保证程序必然停机**：`guard()` 只在程序调用计费的 `run.io` 方法时扣减 `fuel`。纯 JS 死循环（如 `while (true) {}`）、只调 `io.emit` 的循环，或自己 `try/catch` 吞掉 `OutOfFuel` 的代码都不会被 `guard()` 停下来。
  - **不提供基准评测安全性**：在 Harbor 评测中，容器生命周期与运行结束后的评分流程由 Harbor 管理，并不是靠 `guard()` 限制不受信任代码实现的。

**规划中（尚未实现）：运行期自我改写。** 如果后续要运行不受信任或由模型生成的候选 `Program`，真正的隔离（操作系统/容器/进程沙箱、进程外预算控制与独立评分器）必须建在 TypeScript 运行时之外，而不是依赖 `guard()`。

## 循环在什么条件下会结束？

模型可能每轮都请求工具。只看 `toolCalls(reply).length === 0`，无法推出轮数上限。有些程序则可以直接证明有界，例如只遍历一次有限列表。

内置循环的每一轮都会调用 `session.query` 并消耗 fuel。只要预算有限、每次调用和调用之间的计算都能结束，且程序让 `OutOfFuel` 向外抛出，循环最终就会返回或抛错。这无法证明任务已经完成。自定义程序里的 `while (true) {}` 甚至不会消耗 fuel。

## 从 `fuel` 走向宿主策略层

在当前版本中，`guard()` 使用 **`fuel`**（默认 `3000`）作为 `run.io` 的调用次数上限：每次调用 `io.llm`、`io.tool`、`io.readFile`、`io.script` 或脚本内的嵌套 `io.tool` 各消耗 1 单位 fuel，`io.emit` 不消耗 fuel；耗尽时抛出 `OutOfFuel`（CLI 退出码 `2`；内置的 `defineCompaction`、`bounded` 与 `codemode` 会重新抛出该异常，且 `codemode` 会关闭正在运行的 QuickJS 实例）。中断信号（`SIGINT`/`SIGTERM`）则由 `dslh` 通过 `run.signal`（`AbortSignal`）传递给底层模型、工具与辅助函数。

单纯按调用次数计数的 fuel 较为粗糙：交互式用户本来就有 `Ctrl-C`（`AbortSignal`），基准测试本身带有单题超时，而把一次满额推理的 `llm` 请求与一次 `ls` 都算作 1 单位也不够精细。对配合约定使用 `run.io` 的程序而言，把外部调用集中到 `guard()` 后的好处是预算策略可以独立于 loop 代码演进。

**规划演进（尚未实现）**：将固定 `fuel` 推广为宿主可配置的 `Budget` 策略层（支持按费用、token 数、挂钟时间与调用次数计量）。交互式运行默认不设硬杀上限，超额时可暂停询问用户；基准评测直接对齐官方超时；而在无人值守的自动搜索与自我改写场景下，再配合进程/容器外部隔离对每个候选程序施加严格的硬性预算上限。

## 静态分析真正能做的事：守卫性（Guardedness）

相比静态停机，对合作式 agent 程序更有用的静态性质是**守卫性（guardedness）**：每条循环体与递归路径在回到起点前至少执行一次计费的 `io` 调用（借鉴余归纳法中的生产性与受卫递归，Nakano, 2000）。

即便程序老实遵守 `run.io` 约定、不直接调用宿主 API，像 `while (true) {}` 或只调用 `io.emit` 的纯计算死循环也不会消耗 `fuel`。守卫性检查正是针对这一类疏漏：

| 机制 | 当前状态 | 检查或执行的内容 |
| :--- | :--- | :--- |
| **宿主 `guard()`** | 已实现 | 计量 `io.llm`/`tool`/`readFile`/`script` 的 `fuel` 上限（`OutOfFuel`；`emit` 免费）、录制 `IOLog`、匹配已完成前缀回放后切回在线、发出类型化事件。 |
| **`dslh` `AbortSignal` 透传** | 已实现 | 将 `SIGINT`/`SIGTERM` 绑定到 `run.signal`，传递给 `piWorld` 与 `codemode` 以取消在途请求。 |
| **AST 守卫性与成本形状静态检查** | 规划中 | 可靠但不完备的静态告警：标记不含计费 `io` 调用的循环/递归路径，以及单轮成倍放大调用次数的结构（如 `bestOfTwo`）。 |
| **Worker / 进程外看门狗** | 规划中 | 挂钟超时兜底，用于强行终止未受卫的纯同步死循环。 |

## Compaction 契约与 `bounded()`

在 `src/loop.ts` 中，只有真实窗口溢出后的恢复分支会强制要求体积缩小（若 `messageTokens(compacted) >= messageTokens(messages)` 或连续溢出超过 2 次，则返回 `reason: "context_overflow"`）。在常规 `remember` 路径上，内置忠实 style 即使没有缩小上下文也不会被拦截，因为这些失灵情况本身就是值得报告的实测现象：

- **`pi`**：当最新一轮本身就超过 `keepRecent` 时，`findCutPoint` 可能几乎无法裁剪（在一次 16K 窗口实跑中，`pi` 面对 `12.3K` 触发线仅从 `12.7K` 压到 `11.9K`，导致下一轮立刻再次抖动触发）。
- **`claude-code`**：通过 `io.readFile` 重读最多 5 个各 `20_000` 字符的文件，在小窗口下重读后的总体积可能反超压缩前。
- **`swe-agent`**：`maskObservations({ keepLast: 5 })` 始终保留最近 5 条完整输出，仅这 5 条大输出就可能超过紧凑窗口（在 `pilot-v2` 的 `64K` 窗口下曾达到 `107K` token，由此衍生出 [`swe-agent-bounded`](./styles#swe-agent-bounded)）。
- **未加输出上限的模型摘要**：未设置 `maxTokens` 的摘要请求可能生成过长文本。

不同于无法静态判定的停机问题，“压缩后上下文是否变小”是一个只需在单步运行后花 `O(msgs.length)` 时间即可检验的后置条件。`defineCompaction` 在每次触发时自动检验两条契约，仅发出 `compaction-violation` 事件而不改动结果：

1. **`no-shrink`**：`messageTokens(after) >= messageTokens(before)`。
2. **`thrash`**：`messageTokens(after) + overhead(before) >= trigger - δ`（其中 `δ = margin * window`，默认 `5%` 窗口宽度；仅对带有 token `trigger` 的 step 检查）。

单个确定性 step 也有各自的结构性质：`mask` 在占位符短于原输出时单调不增；`truncate` 在存在合法切分点时保留 `[task, note]` 加目标约 `target * window` 的最新后缀（若单轮本身过大且无可切分前缀，则原样返回；需要硬上限时应外包 `bounded()`）；带 `{ maxTokens }` 的 `summarize` 与 `askInContext` 会把可见摘要文本截断在 `maxTokens` 估算 token 以内。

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

| 性质 | 是否保证 | 说明 |
| :--- | :--- | :--- |
| **对 `run.io` 调用的计量与事件记录** | 保证（针对经由 `run.io` 的调用） | `guard()` 对 `llm`、`tool`、`readFile`、`script`（及脚本嵌套 `tool`）扣除 `fuel`、记录 `IOLog` 并发出事件；`io.emit` 免费。 |
| **匹配已完成前缀的 IO 回放** | 保证（仅限匹配前缀） | 在请求与下一条已完成 `IOLog` 记录一致（忽略 `timestamp`）期间返回录制结果，之后切回在线；不复现磁盘文件副作用，也不承诺任意 JS 代码完全确定。 |
| **压缩后上下文体积上界** | 保证（可选开启，按 `pi-ai` 估算） | 使用 `bounded(r, { limit })`，前提为 `messageTokens([...pinned, note]) + overhead <= limit`。 |
| **契约违约可观测** | 保证 | `defineCompaction` 每次触发均检验并发出 `compaction-violation`（`no-shrink`、`thrash`）。 |
| **任意 `--program` TS 代码沙箱隔离** | 不保证 | `--program` 以受信任 TypeScript 在宿主进程直接 `import()` 运行，`guard()` 不阻止绕过 `run.io` 的直接宿主调用，也不提供基准评测安全边界。 |
| **任意循环停机（静态或运行时）** | 不保证 | 静态停机不可判定且依赖模型输出；运行时 `fuel` 只约束计费 `io` 调用，拦不住纯 JS 死循环或被 `catch` 的 `OutOfFuel`。 |
| **摘要质量或任务通过率** | 不保证 | 需通过基准实验实测检验（见[实验设计与进展](./running-and-experiments)）。 |
