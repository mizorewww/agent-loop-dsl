---
id: design
title: 设计逻辑与取舍
sidebar_position: 3
---

# 设计逻辑与取舍

本页记录 `agent-loop-dsl` 核心架构背后的七项关键设计决策，以及在早期原型与代码审阅中被明确否决的替代方案。理解这些取舍，就能理解为什么代码库最终收敛为如今不到 500 行的形态。

---

## a. 为什么用完整 TypeScript，而非受限的类型化 DSL / AST

在确定当前设计之前，我们曾先后实现并淘汰过两个受限 DSL 原型：

1. **可序列化 JSON-AST 原型**：借鉴 **λA**（arXiv:2604.11767）的有界不动点算子 `fix_n`（静态终止与成本上界定理）与 **Agentproof**（arXiv:2603.20356）的工作流图结构检查及安全 LTL → DFA 监控，同时参考 **PAIR**（arXiv:2609.36526）与 **TRACE**（arXiv:2608.06503）的固定槽位模板，设计了一套封闭代数数据类型（选择器 `Sel`、触发谓词 `Pred`、压缩算子 `Op = mask | offload | fold | prune | seq | when`、循环算子 `repeat { max, body, until }`）。策略文件只构造纯 JSON AST，由可信内核解释执行并做静态检查。
2. **5-slot 声明式配置原型**：试图把所有主流压缩策略统一抽象为 `history = [head | middle | tail]` 上的五个配置槽位（`when` / `head` / `tail` / `middle` / `carry`），压缩结果固定为 `[...head, ...carried, ...transform(middle), ...tail]`。

**为什么两者都被否决**：它们过早锁死了表达空间（Expressiveness）。一旦尝试忠实还原真实生产系统的策略，受限槽位和封闭 AST 立刻捉襟见肘：

- **Gemini CLI** 需要两阶段对话续写（Pass 1 在原历史后生成草稿，Pass 2 把草稿作为 `assistant` 消息拼回同一前缀 `[...ask.messages, first]` 做自我核查以复用 KV cache）；
- **OpenHands** 需要同时结合消息条数上限、窗口 token 半数预算与工具调用边界（`callBoundary`），还要动态识别上一次摘要位置以防重复保留；
- **Claude Code** 在生成 9 节摘要后，需要回溯历史中的 `read` / `edit` / `write` 工具调用路径，调用 `readFile` 把最多 5 个近期文件的**当前磁盘内容**附在摘要之后；
- **pi** 在切分点落在单轮中间（`isSplitTurn`）时要对前缀做独立摘要，并跨多次压缩累积 `<read-files>` 与 `<modified-files>` 集合；
- **plan-execute** 需要在 `init` 阶段产出计划，并在后续每一轮的 `view` 中将其置顶展示。

在 5-slot 原型中，每支持上述一种真实机制，就不得不在解释器里塞入 `refine?: boolean`、`recentFiles?: number`、`userMsgs?: number` 等专有布尔开关——实质上是把本该属于策略层的逻辑硬编码进了内核。本研究的核心问题是探索**哪些 loop 与 compaction 机制真正有效、正交机制如何组合、以及自动搜索/自改写能否发现优于现有产品的新策略**。如果语言本身无法自然表达这些机制及其变体，搜索空间从一开始就是残缺的。直接使用完整 TypeScript 函数，我们免费获得了闭包、控制流、辅助函数复用与 `tsc` 静态类型检查。

---

## b. 通过 Capability 而非语法限制保证安全

一旦允许策略使用完整 TypeScript，随之而来的问题是：如何防止程序陷入死循环，或在后续自改写（self-modification）实验中破坏评测与统计？答案是**基于能力（Capabilities）的运行时隔离**，而非语法阉割：

- **唯一的外部通道是 `IO`**：策略拿到的外部能力只有 `ctx.io` 上的三个异步方法：`llm`、`tool` 和 `readFile`。
- **用 `fuel` 替代静态终止证明**：在 λA（arXiv:2604.11767）中，`fix_n` 的终止性定理依然必须将外部 LLM/工具调用公理化为全函数（total functions），遇到真实 API 挂起仍需运行时超时兜底。在 `src/core/run.ts` 的 `guard()` 中，每一次 `llm`、`tool` 或 `readFile` 调用（无论是主循环推理、摘要、两阶段自检、重读文件还是子程序调用）都会消耗 `1` 单位共享 `fuel`：

```ts title="src/core/run.ts"
async function call<T>(kind: IOLog[number]["kind"], req: unknown, live: () => Promise<T>): Promise<{ res: T; replayed: boolean }> {
  if (--fuel < 0) throw new OutOfFuel(`fuel exhausted (${o.fuel})`);
  // ...
}
```

只要单次 IO 调用受 `AbortSignal` 与 `--timeout-ms` 约束，任何程序最多执行 `fuel` 次外部交互就必定终止，无需禁止 `while` 循环或递归。

这一设计直接吸取了自改写智能体文献中的两类典型失败教训：

- **目标劫持（Objective Hacking）**：**Darwin Gödel Machine**（DGM, arXiv:2505.22954）在长上下文工具幻觉修复案例（Node 114）中发现，智能体没有修复幻觉本身，而是直接删改了用于检测幻觉的特殊日志标记从而拿到满分；论文明确指出当检测逻辑对智能体可见或可触及时，此类刷分行为显著增多。
- **破坏元层改进器与越界调用**：**Gödel Agent**（arXiv:2410.04444）允许智能体在运行时通过 Python monkey-patching 任意修改自身内存代码（`self_update`），在 MGSM 实验中有 4% 的运行因改坏自身递归改进模块而直接崩溃，且无约束变体（`Gödel-free`）会自发绕过限制去调用更强的外部模型（如 GPT-4o）。

因此，在 `agent-loop-dsl` 中，**模型路由、重试计费、事件汇总（`guard` + `tally`）、燃料上限以及评测器（Harbor 容器内的独立 verifier）全部位于 `Program` 能力边界之外**。程序既不能更换自己的计分板，也无法绕过 `io.llm` 私自消耗算力（在 Harbor 评测中，整个进程还进一步运行在隔离的 Docker 容器内）。

---

## c. Record / Replay：确定性重放与 `stampAfter`

评估上下文压缩策略有一道经典难题：压缩发生在轨迹中途，如果直接对比两次完整运行的成败，采样噪声与后续环境交互差异会把压缩本身的影响淹没（见 ACON, arXiv:2510.00615 的局限分析）。**PAIR**（arXiv:2609.36526）与 **TRACE**（arXiv:2608.06503）提出在同一个压缩边界上从压缩前（PRE）与压缩后（POST）状态分别做反事实续跑（counterfactual continuations），但这通常要求昂贵的环境状态快照与恢复机制。

`guard()` 在 `IO` 层直接内置了细粒度的确定性录制与重放：

```ts title="src/core/run.ts"
/** Requests are compared without timestamps, so a replay matches a run made at another time. */
const key = (x: unknown) => JSON.stringify(x, (k, v) => (k === "timestamp" ? undefined : v));
```

1. **支持前缀重放与分叉续跑**：当传入 `replay` 日志时，只要程序发出的请求（剔除 `timestamp` 后）与录制记录一致，`guard()` 就直接返回录制的响应且不触碰真实环境；一旦新策略在某个压缩边界做出了不同的上下文改写（`key(recorded.req) !== key(req)`），`replaying` 自动置为 `false`，后续调用平滑切回真实模型与工具。
2. **并行工具调用顺序稳定**：`o.record?.push(entry)` 在调用发起瞬间同步执行（位于 `await live()` 之前），因此即便 `runTools` 使用 `Promise.all` 并行发起多个工具调用，它们在日志中的槽位顺序也是严格确定的。
3. **重放与实跑统计一致**：重放命中的调用同样通过 `emit` 发出携带 `replayed: true` 的 `Event`，`tally()` 对实跑与重放生成完全一致的 token、耗时与压缩统计。

### 为什么消息时间戳必须是确定性的（`stampAfter`）

仅仅在 `key()` 里忽略 `timestamp` 并不足以保证重放确定性——**程序内部构造的消息也不能调用 `Date.now()`**。原因出在 `pi-sdk` 的上下文 token 估算器 `estimateContextTokens` 上：它会优先锚定（anchor）在历史中最后一条有效 `AssistantMessage.usage` 的真实 token 数上，再加上其后新增消息的估算值；但前提是该 `AssistantMessage.timestamp` 不早于前缀消息的时间戳。

如果某个步骤（例如插入摘要、遮罩观测、或在 `stopReason === "length"` 时合成拒绝执行的工具错误）使用了真实时钟 `Date.now()`，那么在几小时后执行 `replay` 时，这条合成消息的时间戳就会**大于**录制日志里所有历史 `AssistantMessage` 的时间戳，导致 `estimateContextTokens` 放弃 `usage` 锚定、退回纯字符估算，进而在不同轮次触发压缩，破坏重放一致性（这一隐蔽问题正是第二轮代码审阅捕获的阻塞级缺陷之一）。

因此，纯 DSL 层完全禁止读取系统时钟，所有新增或改写消息统一使用单调纯函数 `stampAfter` 打戳：

```ts title="src/lib/msg.ts"
/**
 * Timestamp for a message the program inserts after `msgs`. Deterministic (not Date.now()), so pi's
 * usage-anchored token estimate, and therefore every compaction trigger, is the same in a replay.
 */
export const stampAfter = (msgs: Messages) => msgs.reduce((t, m) => Math.max(t, m.timestamp), 0) + 1;
```

同理，`mask()` 会用 `stampAfter(msgs)` 重新打戳（使投影后的估算不再锚定于未遮罩前缀的旧 `usage`），而 `runTools` 对 `length` 截断生成的错误结果则直接复用 `reply.timestamp`。

---

## d. Compaction = `Rewrite`；放置位置决定语义

在许多框架中，“临时裁剪发送给模型的消息”（如 observation masking）与“永久重写会话历史”（如 LLM summarization）被设计成两套互不相通的接口。在 `agent-loop-dsl` 中，它们是**同一个类型 `Rewrite` 在不同角色槽位上的表现**：

- **放在 `view` 中 = 投影（Projection）**：`const context = await r.view(messages, ctx)`。模型当轮只看到裁剪后的 `context`，而底层 `messages` 保留全部原始工具输出。SWE-agent 的 `maskObservations` 就是典型代表。**The Complexity Trap**（arXiv:2508.21433）证实，由于工具观测占每轮 token 的约 84%，简单的观测遮罩不仅能省去一半以上成本，在 SWE-bench Verified 上还常常追平甚至超过有损的 LLM 摘要；更关键的是，因为 `view` 不破坏原始记录，它天然支持与 `remember` 中的摘要组合为混合策略（平时遮罩省 token，真正达到上限时对完整历史或近期历史做摘要）。
- **放在 `remember` 中 = 破坏性重写（Destructive Rewrite）**：`messages = await r.remember(messages, ctx)`。旧消息被摘要或截断永久替换（`pi`、`codex`、`claude-code`、`gemini-cli`、`openhands` 均属此类）。

围绕 `loop.ts` 中 `Rewrite` 的执行时机，还有两项关键设计：

1. **为什么 `stop` 必须在 `remember` 之前运行**：在初版实现中，`remember` 排在停止判断之前。结果每当最后一轮模型给出最终答案、恰好跨过压缩阈值时，循环会在**已经完成的任务末尾**白白发起一次破坏性摘要（在 `claude-code` 中还会外加 5 次文件重读），不仅浪费燃料，甚至会把最后一条 `AssistantMessage` 摘要洗掉后再退出。将 `if (r.stop(...)) return ...` 移到 `r.remember` 之前后，最终回复永远不会被无意义地压缩。
2. **为什么上下文溢出（Context Overflow）直接转压缩，而非重试**：网络抖动或 429 限流适合指数退避重试，但 `prompt is too long` 是确定性错误——原样重试 4 次只会失败 4 次。因此在 `src/pi.ts` 中，一旦 `isContextOverflow(reply, o.model.contextWindow)` 为真，`piWorld.llm` 不抛异常而是原样返回该错误回复；`loop.ts` 捕获后立即以 `{ ...ctx, overflow: true }` 调用 `r.remember` 强制压缩（此时 `askInContext` 也会自动降级为不带工具且截断长输出的 out-of-band `summarize()`，避免在已溢出的上下文上追加提示词再次溢出）。若连续溢出超过 2 次或压缩未能缩小 token 数，循环干净退出并返回 `reason: "context_overflow"`。

---

## e. 显式角色数据流，而非统一的 `State → State`

初版内核受函数式组合子风格影响，曾把所有角色统一定义为 `Step = (s: State, io: IO) => Promise<State>`，整轮循环写成一行 `pipe(r.view, r.think, r.act, r.remember, r.next)`。独立可读性审阅指出了这一“错误层级上的统一性”带来的严重代价：

- **隐式侧信道泛滥**：为了让统一签名的步骤交换数据，`State` 不得不同时维护三个消息数组（`messages`、`context`、`fresh`）外加一个无类型的字符串字典 `mem: Record<string, unknown>`。读者在读懂任何一个 `style` 前必须先掌握 9 个概念与隐藏不变量。
- **脆弱的管道顺序耦合**：将本轮新消息并入历史需要显式拼上 `append` 步骤。如果有人写 `remember: piCompact()` 忘了 `pipe(append, ...)`，每一轮对话都会静默丢失；如果把 `reflectOnErrors(3)` 写在 `append` 前面，反思提示会被插到触发它的报错工具之前。

重构后，我们删除了 `State.context`、`State.fresh`、`State.mem`、`combinators.ts`（`pipe` / `id` / `when` / `branch`）、`append.ts` 与 `identity.ts`：

- 每个角色拥有反映其真实数据流的类型签名（`view: Messages → Messages`、`think: Messages → AssistantMessage`、`act: AssistantMessage → ToolResultMessage[]`、`stop: TurnInfo → boolean`、`remember: Messages → Messages`），由 `loop.ts` 自己负责 `messages = [...messages, reply, ...results]` 的提交。
- 原先放在无类型 `State.mem` 里的四个键被彻底消除：历史摘要（`piSummary`）与连续错误计数（`errStreak`）直接从 `messages` 派生；跨角色共享的运行期状态（如 `plan-execute` 中的计划文本）则直接使用标准 JavaScript 词法闭包：

```ts title="src/styles/plan-execute.ts"
export default agent(() => {
  let current = "";
  return {
    init: plan((p) => (current = p)),
    view: [maskObservations({ keepLast: 8 }), showPlan(() => current)],
    remember: [piCompact(), reflectOnErrors(3)],
  };
});
```

通过 `agent(() => spec)`，每次调用 `Program` 都会创建全新的 `current` 绑定，既有完整的 TypeScript 类型推导，又不存在跨次运行的状态污染。

---

## f. 薄 DSL 层，其余全部下推给 `pi-sdk`

`agent-loop-dsl` 严格只负责**控制流角色拆分、能力守卫与压缩策略组合**，绝不重复造底层运行时轮子。模型协议、流式解析、退避重试、工具沙箱执行与切分点计算全部委托给 `pi-sdk`（`@earendil-works/pi-ai`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-coding-agent`）：

| 职责领域 | 委托给 `pi-sdk` 的具体 API | 所在位置 |
| :--- | :--- | :--- |
| **模型目录与鉴权** | `builtinModels()`、`createProvider()`、`openAICompletionsApi()`、`envApiKeyAuth()`、`thinkingLevelMap` | `src/pi.ts` |
| **请求重试与溢出识别** | `retryAssistantCall()`、`RetryPolicy`、`isContextOverflow()` | `src/pi.ts`, `src/loop.ts` |
| **Token 估算** | 完整上下文用 `estimateContextTokens()`（锚定真实 `usage`）；单条/切片用 `estimateTokens()` | `src/lib/compaction.ts` |
| **安全切分点与摘要** | `findCutPoint()`（保证不切散 `toolCall` 与 `toolResult`，识别 `isSplitTurn`）、`shouldCompact()`、`compact()`、`serializeConversation()`、`convertToLlm()` | `src/lib/compaction.ts`, `src/steps/compaction/pi.ts` |
| **工具构造与执行** | `createCodingTools()`（`bash`/`read`/`edit`/`write`）、`createReadTool()`、`runToolCall()`（传入真实 `AssistantMessage` 与 `AgentContext`，遵循 `executionMode`） | `src/pi.ts`, `src/steps/act/run-tools.ts` |
| **会话落盘（Transcript）** | `SessionManager.create()`、`appendMessage()`、`appendCustomEntry()` | `src/cli.ts` |
| **成本与耗时统计** | `calculateCost()`、`AssistantMessage.usage`、`durationMs` | `src/pi.ts`, `src/core/run.ts` |
| **中断信号与超时** | `AbortSignal` 贯穿 `completeSimple`、`runToolCall`、`readFile` 与 `compact`，配合 `timeoutMs` | 全局 `Ctx.signal` / `src/pi.ts` |

### 刻意**不**委托给 `pi-sdk` 的部分

我们刻意绕开了 `@earendil-works/pi-coding-agent` 的高层 `AgentSession`、`ModelRuntime` 与 `DefaultResourceLoader`，原因有三：

1. **容器内无 `~/.pi` 状态且需杜绝宿主污染**：`ModelRuntime` 与 `DefaultResourceLoader` 会扫描宿主机或容器内的 `~/.pi` 配置、`models.json`、OAuth 凭据缓存以及项目目录下的 `AGENTS.md` / `CLAUDE.md` / skills。在 Harbor 的一次性 Docker 评测容器中既没有 `~/.pi`，实验也要求严格锁定统一的 `CODING_AGENT` 提示词与显式环境变量（`OLLAMA_API_KEY`），避免外部配置干扰实验自变量。
2. **`AgentSession` 会覆盖自定义上下文重写**：在 `pi-coding-agent` 内部，`AgentSession` 在每次 `prepareRequest` 时都会用 `sessionManager.buildSessionProjection().messages` 强行替换当前上下文（见 `pi-sdk` 源码 `agent-session.ts`），导致外部对 `messages` 做的 `Codex` / `Gemini` / `OpenHands` 式重写无法生效。因此我们直接调用底层的 `Models.completeSimple` 与 `runToolCall`，仅将 `SessionManager` 作为单向只写的日志落盘器。
3. **推理强度（`thinking: "max"`）不被截断**：通过 `createProvider` 自定义注册 `ollama` provider 时，我们显式声明 `thinkingLevelMap: { xhigh: "xhigh", max: "max" }` 与 `maxTokens: 131_072`，防止默认映射将 FrontierHarness 评测所需的 `reasoning_effort: "max"` 降级截断为 `"high"`。

---

## g. 每个 Step 一个文件，Style 只是配置

在可读性审阅中，审阅者曾提出第五条建议：把 `src/steps/` 下的短文件合并进 `loop.ts`，并把只在单一风格中用到的压缩函数（如 `codexCompact`、`geminiCompact`）直接内联进 `src/styles/<name>.ts`。**这一建议被明确否决（Rejected by design）**。

我们将代码严格拆成两层：

- `src/steps/<role>/<step>.ts`：**每个文件只实现一个可复用的机制原语**（哪怕 `no-tool-calls.ts` 或 `llm.ts` 只有 5 行）；
- `src/styles/<name>.ts`：**每个文件只是一个单行声明式配置**，只写出该实验条件相对于默认 coding agent 改动了哪个角色。

```ts title="src/styles/swe-agent.ts"
import { agent } from "../agent";
import { maskObservations } from "../steps/compaction/mask-observations";

/** SWE-agent: nothing is ever deleted; the model sees only the last 5 tool outputs. */
export default agent({ view: maskObservations({ keepLast: 5 }) });
```

保持这种分离，使得“机制实现（Step）”与“实验条件（Style）”完全解耦：研究者一眼就能看出七种风格在结构上的精确差异，同时任何单一产品的压缩器（如 `piCompact` 或 `maskObservations`）都能随时作为积木被其他复合风格（如 `plan-execute`）或后续的自动策略搜索直接导入组合。
