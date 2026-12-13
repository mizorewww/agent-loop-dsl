---
id: concepts
slug: /concepts
title: 核心概念
description: start() 显式循环、history/context/IOLog/turn 的区分、view 与 remember、以及 io 边界。
---

一个 agent 就是一个类型为 `Program` 的异步函数。[简介](./intro) 展示了如何用 `start(task, run)` 写出完整循环。循环结构借鉴了 `mini-swe-agent`。名字相近的内置 `swe-agent` 则是一种上下文策略，用 `maskObservations` 遮盖较早的工具结果。

## 追踪完整一轮

```mermaid
flowchart TD
  Start["history = [session.task]"] --> View["1. context = session.view(history, turn, ...)"]
  View --> Query["2. reply = session.query(context)"]
  Query --> Ovf{"session.isOverflow(reply)?"}
  Ovf -- "是" --> Recover["smaller = session.recover(history, turn, ...)"]
  Recover --> Shrunk{"已缩小且连续溢出 <= 2 次？"}
  Shrunk -- "是" --> Reassign["history = smaller"]
  Reassign --> View
  Shrunk -- "否" --> ExitOvf["返回 reason: context_overflow"]
  Ovf -- "否" --> Exec["3. results = session.execute(reply, context, turn)"]
  Exec --> Append["4. history = [...history, reply, ...results]"]
  Append --> Stop{"5. toolCalls(reply).length === 0?"}
  Stop -- "是" --> ExitOk["返回 reason: completed"]
  Stop -- "否" --> Remember["6. history = session.remember(history, turn, ...)"]
  Remember --> View
```

| 概念 | 含义与生命周期 |
| :--- | :--- |
| **`history`** | 程序维护的对话数组（`Messages`），按轮追加，也可被 `session.remember` 或 `session.recover` 压缩替换。它是普通数组引用，框架不会阻止用户代码自行修改它。 |
| **`context`** | 本轮传给模型的消息输入。未做投影时即 `history`；调用 `const context = await session.view(history, turn, ...)` 后，同时传给 `session.query(context)` 与 `session.execute(reply, context, turn)`，而只向 `history` 追加结果。 |
| **`IOLog`** | 仅在开启 `--record` 时写入，只包含经过 `run.io` 的受管调用：`llm`、`tool`、`read`、`script`（不含 `turn`）。单轮常产生多条记录。 |
| **`turn` 事件** | 独立于 `IOLog` 的事件，用于生成会话转录与统计。`session.query` 不提交轮次；每次 `session.execute` 发出 1 条 `turn`（即使最后一条回复无工具调用，`results` 为 `[]`）。 |

## `view`、`remember` 与 `recover`

三者共用同一 `Rewrite = (msgs: Messages, ctx: Ctx) => Messages | Promise<Messages>` 类型：

| 维度 | `session.view`（单轮投影） | `session.remember`（持久改写） |
| :--- | :--- | :--- |
| **对 `history` 的影响** | 本身不改写 `history`，只生成当轮 `context`。 | 返回的新数组重新赋值给 `history`。 |
| **执行时机与统计** | `query` 前执行；计入 `summary.json` 的 `projections`。 | 非终止轮末尾执行，受 `run.remember`（如 `--bounded`）包裹；计入 `compactions`。 |
| **提示词缓存** | 每轮修改较早消息会使该位置之后的缓存失效。 | 未压缩轮次只在末尾追加，缓存命中率高。 |
| **常见内置 step** | `maskObservations`、`showPlan` | `piCompact`、`codexCompact`、`claudeCodeCompact`、`geminiCompact`、`truncate`、`bounded`、`reflectOnErrors` |

- **溢出恢复**：当 `session.isOverflow(reply)` 为 `true` 时，跳过 `execute` 并调用 `session.recover(history, turn, rewrite?)`（以 `overflow: true` 触发压缩）。结果变小且连续溢出不超过 `2` 次时返回缩小后的 `Messages`，否则返回 `undefined` 以便退出 `context_overflow`；`session.execute` 会清零连续溢出计数。
- **可选数组与 `--bounded`**：`remember` 与 `recover` 均接受省略（默认原样返回）、单个 `Rewrite` 或 `Rewrite[]`，并统一由 `run.remember`（如 `--bounded`）包裹，因此开启 `--bounded` 时即使 `none` 调用 `session.recover(history, turn)` 也能尝试恢复。

## `Program` 与 `io` 边界

`type Program = (task: string, run: Run) => Promise<Result>` 将所有受管副作用收口到 `run.io`（宿主通过 `guard()` 包裹底层 `World`）：

| 方法 | 作用 | Fuel |
| :--- | :--- | :--- |
| `io.llm(req, signal?)` | 发起模型请求。 | 1 |
| `io.tool(call, ctx, signal?)` | 执行已声明工具（`bash`、`read`、`edit`、`write`）。 | 1 |
| `io.readFile(path, signal?)` | 读取工作区文件（供 `claudeCodeCompact` 使用）。 | 1 |
| `io.script(call, run)` | 执行一次 `codemode` 脚本（嵌套 `io.tool` 另计）。 | 1 + 嵌套数 |
| `io.emit(event)` | 发出带类型 `Event`（`turn`、`compaction` 等）。 | 0 |

- **Fuel 仅计量受管调用**：耗尽抛出 `OutOfFuel`（CLI 退出码 `2`）；`guard()` 不保证任意不调 `io` 的 TypeScript 代码停机。
- **回放语义（`--replay`）**：匹配已完成的 `IOLog` 条目时直接返回录制结果，**跳过磁盘上的文件/命令副作用**；一旦分叉即切换为实时执行（见[录制与回放](./guides/record-and-replay)）。
- **组合与快捷方式**：任意内置 `styles` 都可透传同一个 `run` 直接调用。若仅需标准单层循环，可选用兼容快捷方式 `agent(spec)`（见[改写 Loop](./changing-the-loop)与[核心 API](./reference/agent-and-core)）。
