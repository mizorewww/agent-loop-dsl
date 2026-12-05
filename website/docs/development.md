---
id: development
title: 开发过程
sidebar_position: 8
---

# 开发过程

尽管 `agent-loop-dsl` 的核心代码量不到 500 行，但在进入真实基准实验之前，它经历了与独立审阅模型的**三轮严格交叉审阅（Review Loop）**，并配套了一套完全离线、毫秒级运行的确定性测试体系。

---

## 1. 独立模型的三轮审阅闭环

在初版实现完成后，我们使用独立的强推理模型对全部源码与 `pi-sdk` 上游声明进行了三轮只读代码与可读性审计，每一轮发现的问题都转化为回归测试后再进入下一轮核验。

### 第一轮：架构边界、`pi-sdk` 复用与可读性重构

第一轮包含并行的两份审计：**架构与 `pi-sdk` 对齐审计**（共 14 项发现）与 **逐文件可读性审计**（将学习门槛从 9 个概念压缩至 3 个）。捕获的核心缺陷包括：

- **最后一轮被误压缩（Final-turn compaction）**：初版将 `remember` 放在停止判断 `next` 之前，导致任务完成、模型给出最终答案的那一轮一旦跨过阈值就会触发破坏性摘要（在 `claude-code` 中甚至会白白重读 5 个文件并覆盖最终回答）。修复后 `stop` 先于 `remember` 执行。
- **统一的 `Step = (State, IO) => Promise<State>` 造成隐式耦合**：初版在 `State` 上同时维护 `messages`、`context`、`fresh` 三个数组和无类型字典 `State.mem`，需要手动 `pipe(append, ...)` 提交本轮消息——漏写 `append` 会静默丢弃整轮对话，把 `reflectOnErrors` 写在 `append` 前则会把反思提示插在报错工具之前。重构后改为五角色显式数据流，删除 `context`、`fresh`、`mem`、`append.ts` 与 `combinators.ts`，跨角色状态改用 `agent(() => spec)` 闭包。
- **手写基础设施与抽象泄漏**：
  - 初版手写 `chars / 4` 与 `JSON.stringify(m).length` 估算 token，忽略了模型返回的真实 `AssistantMessage.usage`；重构后全面改用 `pi-sdk` 的 `estimateContextTokens` 与 `findCutPoint`。
  - 初版手写 `Bun.sleep` 循环重试，导致 `aborted` 请求与上下文溢出（4xx）被盲目重试高达 12 次；重构后委托给 `retryAssistantCall`，并将 `isContextOverflow` 交由 `loop.ts` 直接转压缩。
  - `claudeCodeCompact` 原先通过伪造 `cc_reread_` 工具调用来重读文件，污染了工具调用计数；重构后在 `World` 上引入显式的 `readFile` 能力。
  - 摘要请求原先直接传 `tools: true` 而未关闭工具调用，若模型返回工具调用会导致摘要文本混入 JSON；重构后补齐 `LLMOptions` 并在 `askInContext` 中强制 `toolChoice: "none"`。
  - `runTools` 原先未拦截因 `stopReason === "length"` 被截断的工具调用（存在执行半截 `bash`/`write` 参数的风险），且缺少全局 `AbortSignal` 传递与 `SessionManager` 会话落盘；重构后全部补齐。
  - `guard()` 在重放模式下原先跳过了事件统计，导致 `--replay` 生成的 `summary.json` 计数全为零；重构后无论实跑还是重放均发出带 `replayed` 标记的类型化 `Event`。

### 第二轮：捕获重构引入的 4 个深水区阻塞缺陷

第二轮审计在确认第一轮问题修复及 Harbor CLI 兼容性无损的同时，精准揪出了 4 个在常规浅层测试中极易漏网的阻塞级缺陷（外加 5 项细节改进）：

1. **In-context 压缩器在溢出恢复时死锁或空转**：当 `think` 触发 `isContextOverflow` 后，`codex` 与 `claude-code` 调用 `askInContext` 在**已经溢出的 `msgs`** 后面又追加了一段摘要提示词，必然再次溢出报错；而若某个压缩器返回了新数组但未真正把 token 压小，`loop.ts` 会无限循环直至耗尽全部 `fuel`。
   - **修复**：`askInContext` 在 `ctx.overflow` 为真或自身请求返回溢出时，自动降级为不带工具且截断长输出的 out-of-band `summarize()`；`loop.ts` 增加 `++overflows > 2 || tokens(compacted) >= tokens(messages)` 守卫，无法缩小时立即以 `"context_overflow"` 干净退出。
2. **`keepLastTokens` 对单条助手消息误用 `tokens([m])`**：`tokens()` 底层调用的 `estimateContextTokens` 会锚定在 `AssistantMessage.usage.totalTokens` 上。对单条消息 `[m]` 调用它时，会把当时整轮对话数万 token 的累计 `usage` 算在一条消息头上（此前因 `fake.ts` 中 `totalTokens: 0` 而被掩盖）。
   - **修复**：引入纯单条求和的 `estimate()`，在 `keepLastTokens`、`gemini` 与 `openhands` 的切片预算中严格使用 `estimateTokens(m)`，仅对完整上下文使用 `tokens(msgs)`，并在 `fake.ts` 中加入模拟真实 `usage` 的测试模式。
3. **`openhandsCompact` 在第 2 次及后续压缩时重复保留多份摘要**：默认 `keepFirst = 4` 在首次压缩遇到 `toolResult` 时经 `callBoundary` 回退到索引 `3` 插入摘要；第二次压缩时索引 `4` 恰好是 `assistant` 消息，`callBoundary(msgs, 4)` 不回退，导致旧摘要被吞进 `head` 原样保留、未能卷入新摘要，上下文中同时残留新旧两份 `<summary>`。
   - **修复**：定位已有的 `openhands-summary` 索引，强制 `head` 在旧摘要之前截断，确保旧摘要每次都被重新融合替换。
4. **`runTools` 在 `stopReason === "length"` 分支调用了 `Date.now()`**：拒绝执行截断工具调用时生成的错误 `toolResult` 使用了系统时钟 `Date.now()`。在后续执行 `--replay` 时，这个晚于录制时刻的时间戳会导致 `estimateContextTokens` 在余下整场重放中放弃 `usage` 锚定，使压缩触发轮次发生漂移。
   - **修复**：改用确定性的 `reply.timestamp`；同时修复 `mask()` 使用 `stampAfter(msgs)` 重打戳、`showPlan` 改用 `handoffMessage("plan", ..., [])`、`piCompact` 跨轮继承文件集合，以及 `geminiCompact` 第二阶段直接续写 `[...ask.messages, first]` 以共享第一阶段的前缀缓存。

### 第三轮：最终回归核验

第三轮审计对修复提交（`07ca8a3`）及全部源码进行了复核：确认上述 4 项阻塞问题与全部细节问题均已根除，纯 DSL 层（`core/`、`loop.ts`、`agent.ts`、`lib/`、`steps/`、`styles/`）已无任何系统时钟调用，并评估了 `openhands` 在极小窗口/超大首轮输出下的边界终止安全性，给出 **`VERDICT: NO BLOCKING ISSUES`**。

---

## 2. 离线确定性测试策略（`test/`）

为了让控制流与压缩逻辑的每一次改动都能在数毫秒内得到验证，全部单元测试（`bun test`）均不发起真实网络请求，分为四个层次：

### 脚本化假世界（`test/fake.ts`）
`fakeWorld` 完整实现了 `World` 接口，并由**真实的 `guard()`** 包装成 `fakeIO`：默认模拟一个先连续执行 `turns` 轮 `bash` / `read` 工具调用（每轮生成 200 行、约 3K tokens 的大体积输出）、最后给出总结回答的智能体；自动识别摘要/规划请求（`!r.tools || r.options?.toolChoice === "none"`）并返回 `<summary>`；同时支持开启 `usage: true` 模拟真实提供商上报的累计 `usage.totalTokens`，以及通过 `override` / `respond` 注入任意溢出或故障响应。

### 内核、循环与重放不变量（`test/core.test.ts`, `test/loop.test.ts`）
- 验证死循环智能体在 `fuel` 耗尽时精确抛出 `OutOfFuel` 且剩余燃料归零；
- 验证 `record` 录制的运行在一个“调用即抛错”的死 `World` 上完成 `replay`，产出的消息序列、轮数以及 `tally()` 统计（含压缩次数与 token 汇总）与实跑完全一致，且在任务指令变化（分叉）后自动切回在线调用；
- 验证 `stop` 先于 `remember` 执行（最后一轮绝不被压缩）；
- 验证**同一个 `truncate` 函数**放在 `view` 中保持 `messages` 完整（只裁剪模型请求），放在 `remember` 中则永久改写 `messages`。

### 全步骤、全风格与底层协议载荷测试（`test/steps.test.ts`, `test/styles.test.ts`, `test/pi.test.ts`）
- 遍历全部压缩器与全部 7 种内置 `styles`：在小窗口（12K / 16K）下验证压缩按预期阶段（`view` vs. `remember`）触发、上下文体积严格缩小、切分结果绝不以孤立 `toolResult` 开头、摘要期间零工具调用；在 1M 大窗口下验证零误触发；
- 在 `test/pi.test.ts` 中通过 `onPayload` 钩子在不联网的情况下捕获 `pi-ai` 发往线路的真实 OpenAI-completions JSON 载荷，验证 `deepseek-v4.1-flash:1017` 的 `reasoning_effort: "max"` 未被截断、历史 `thinking` 块转换无误，且 `--thinking` 均匀覆盖主循环与各类摘要调用。

### 审阅回归测试（`test/regressions.test.ts`）
将第二轮审阅发现的所有边界情况固化为永久回归测试：包括溢出时 `askInContext` 自动切换至 out-of-band `summarize`、不缩小上下文的压缩器在溢出时不空转耗尽 `fuel`、开启真实 `usage: true` 下全部 5 种 LLM 压缩风格端到端跑通、`openhands` 连续多次压缩始终只保留唯一一份摘要，以及 `length` 截断工具错误的时间戳确定性。
