---
id: concepts
slug: /concepts
title: 核心概念
description: Program 与 io、loop 的五个角色，以及 view 与 remember 的区别。
---

在 `agent-loop-dsl` 中，每个 agent 都是一个通过 `io` 访问外部世界的 `Program`；大多数程序由 `agent()` 构造，只需把 `Rewrite` 函数放入 `view` 或 `remember` 即可：

```ts
import { agent, codexCompact, maskObservations } from "./src/dsl";

// agent() 返回一个 Program: (task: string, run: Run) => Promise<Result>
export const myStyle = agent({
  view: maskObservations({ keepLast: 5 }),     // 临时投影：仅影响当轮请求
  remember: codexCompact({ threshold: 0.9 }),  // 持久改写：更新保存的历史
});
```

## `Program` 与 `io`

一个 `Program` 是接收任务字符串与运行句柄 `Run`、返回 `Result` 的异步函数：

```ts
type Program = (task: string, run: Run) => Promise<Result>;
```

程序本身不直接导入 HTTP 客户端、文件系统或子进程模块，所有外部交互都必须经过 `run.io`（`IO` 接口，由宿主侧 `guard()` 包裹底层 `World` 生成）：

| 能力方法 | 作用 | Fuel 消耗 |
| :--- | :--- | :--- |
| `io.llm(req, signal?)` | 携带 `system`、`messages`、`tools` 与 `options` 请求语言模型。 | 1 单位 |
| `io.tool(call, ctx, signal?)` | 执行一次已声明的编程工具（`bash`、`read`、`edit`、`write`）。 | 1 单位 |
| `io.readFile(path, signal?)` | 直接读取工作区文件的当前内容（供 `claudeCodeCompact` 重读文件使用）。 | 1 单位 |
| `io.script(call, run)` | 将一次 `codemode` QuickJS 脚本作为单步记录；脚本内的嵌套 `io.tool` 调用各自扣减 fuel。 | 1 单位 + 嵌套调用数 |
| `io.emit(event)` | 向事件收集器发出带类型的 `Event`（如 `turn`、`compaction`、`compaction-violation`、`bounded-fallback`）。 | 0 单位 |

无需限制 TypeScript 语法，把所有副作用收口到 `io` 即可同时获得三项性质：

1. **运行时 fuel 上界**：每次 `io` 调用扣减 1 单位 `fuel`，耗尽时抛出 `OutOfFuel`（CLI 退出码 `2`）。
2. **确定性离线回放**：`guard()` 将每次调用记入 `IOLog`；传入 `--replay` 时，只要请求匹配就直接返回录制结果。
3. **函数式组合**：因为每个 style 都是一个 `Program`，父 `Program` 可以像调普通异步函数一样调用 `await styles.pi!(subtask, run)`，子 agent 自动与父程序共享同一个 `io` 的 fuel 计数、事件流与回放日志。

## Loop 与五个角色

`agent(spec)` 初始化运行上下文 `ctx`，先对 `[user(task)]` 执行一次 `init`，随后进入 `loop(roles, messages, ctx)`：

```mermaid
flowchart TD
  Init["init([user(task)], ctx)"] --> View["1. view(messages, ctx) -> context"]
  View --> Think["2. think(context, ctx) -> reply"]
  Think --> Ovf{"是否发生窗口溢出？"}
  Ovf -- "是" --> CompactOvf["remember(messages, { ...ctx, overflow: true })"]
  CompactOvf --> Shrunk{"已缩小且连续溢出 <= 2 次？"}
  Shrunk -- "是" --> View
  Shrunk -- "否" --> ExitOvf["返回 reason: context_overflow"]
  Ovf -- "否" --> Act["3. act(reply, { ...ctx, context }) -> results"]
  Act --> Append["messages = [...messages, reply, ...results]"]
  Append --> Stop{"4. stop(turnInfo)？"}
  Stop -- "是" --> ExitOk["返回 reason: completed"]
  Stop -- "否" --> Remember["5. remember(messages, ctx) -> messages"]
  Remember --> View
```

每个角色都带有简短的默认实现，因此编写一个 style 只需声明与默认行为不同的部分：

- **`init`**（`Rewrite | Rewrite[]`，默认原样返回）：在第 1 轮开始前执行一次（例如 `plan()` 在动手调工具前先生成编号计划）。
- **`view`**（`Rewrite | Rewrite[]`，默认原样返回）：在每轮开始时计算临时列表 `context`，决定模型这一轮看到什么。
- **`think`**（`Think`，默认 `llm`）：基于 `context`、`ctx.system` 与当前工具声明调用 `ctx.io.llm`。
- **`act`**（`Act`，默认 `runTools()`）：执行 `reply` 中的工具调用（默认并行，遇到 `parallel: false`、本地工具或 `executionMode === "sequential"` 时改为串行）。若回复因达到输出上限被截断（`stopReason === "length"`），直接返回错误提示而不执行可能残缺的参数。
- **`stop`**（`Stop`，默认 `noToolCalls`）：检查 `{ reply, results, messages, turn }`，返回 `true` 时 loop 以 `reason: "completed"` 结束。
- **`remember`**（`Rewrite | Rewrite[]`，默认原样返回）：在每个未停止轮次的末尾改写 `messages`，改写结果持久保留到后续所有轮次。

**窗口溢出恢复**：当模型接口返回真实的 context window 溢出错误时，`loop()` 会跳过 `act`，直接调用 `remember(messages, { ...ctx, overflow: true })`。`defineCompaction` 看到 `ctx.overflow` 后，即使平时的 `when` 条件尚未满足也会立即执行压缩。如果压缩后 `messageTokens(compacted) >= messageTokens(messages)`，或者连续溢出超过 2 次，`loop()` 会安全退出并返回 `reason: "context_overflow"`。

## `view` 与 `remember`

`view` 与 `remember` 接收完全相同的 `Rewrite` 函数类型：

```ts
type Rewrite = (msgs: Messages, ctx: Ctx) => Messages | Promise<Messages>;
```

同一个 `Rewrite` 放在不同位置，决定了它是单轮临时滤镜还是持久历史改写：

| 维度 | `view`（临时投影） | `remember`（破坏性改写） |
| :--- | :--- | :--- |
| **已保存的 `messages` 列表** | 原封不动保留在内存中。 | 被返回的 `Messages` 永久替换。 |
| **执行时机** | 每轮开始、`think` 之前。 | 每个未结束轮次末尾（以及窗口溢出恢复时）。 |
| **对提示词缓存的影响** | 若每轮滑动修改较早位置的消息（如滑动遮盖窗口），从修改点往后的缓存前缀会在每轮失效。 | 未触发压缩的轮次始终只在末尾追加消息（缓存命中率高），仅在压缩发生的那一轮重置前缀。 |
| **`summary.json` 统计项** | 累加 `projections`。 | 记入 `compactions` 并记录 `contracts.postFractions`。 |
| **常见内置 step** | `maskObservations`、`showPlan` | `piCompact`、`codexCompact`、`claudeCodeCompact`、`geminiCompact`、`truncate`、`bounded`、`reflectOnErrors` |

两者可以在同一个 agent 中组合使用：平时用零模型开销的 `view` 遮盖旧输出以控制单轮体积，快要触及窗口上限时再由 `remember` 执行历史摘要折叠：

```ts
import { agent, maskObservations, piCompact } from "./src/dsl";

export default agent({
  view: maskObservations({ keepLast: 8 }),
  remember: piCompact(),
});
```
