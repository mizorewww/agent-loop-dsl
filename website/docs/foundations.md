---
id: foundations
slug: /foundations
title: 基础概念
description: 通过 4 轮编程任务理解 agent loop、context、history 与 IO 日志，并用普通变量赋值完成上下文压缩。
---

本页简要介绍 `agent-loop-dsl` 中编程 agent loop 的基本运行方式。如果你已经熟悉这些内容，可以直接看[快速开始](./quickstart)。

## 一次 4 轮编程任务

编程 agent 是语言模型在循环中调用工具（`read`、`edit`、`bash`、`write`）完成任务的过程：

```text
Turn 1: 请求 [user("修复 src/app.ts 测试")] -> reply1: read("src/app.ts") -> result1
Turn 2: 请求 [user, reply1, result1]        -> reply2: edit("src/app.ts") -> result2
Turn 3: 请求 [..., reply2, result2]         -> reply3: bash("bun test")   -> result3
Turn 4: 请求 [..., reply3, result3]         -> reply4: 总结（无工具调用） -> stop
```

每次请求都带上当前消息、系统提示和工具定义。正常一轮里，`session.execute` 先执行 `reply` 请求的工具，循环再把回复和工具结果一起追加到 `history`。最后一轮即使只有文字回复，也走同一条路径，此时工具结果是空数组。

## Context、History 与 IO 日志

- **`history`**：跨轮次延续的工作消息列表；每轮的 `reply` 与工具结果都会以不可变方式追加进去，不改动旧列表。
- **`context`**：这一轮实际放进模型请求的消息列表。完整的模型输入还包括 system prompt 和工具定义。
- **IO 日志**：仅在开启 `--record` 时记录。它记录受保护的 `llm`、`tool`、`read`、`script` 调用，并不保证无条件覆盖所有事件。

## Context Window 与压缩

模型 API 对每次请求都有固定的 **context window**（token 上限），由 system prompt、工具定义和 `context` 共同占用。随着轮次增加，文件内容、命令输出和报错日志会越积越多；请求超出上限时，API 会直接拒绝，因此需要缩短较早的消息：

- **观测遮盖（Observation Masking）**：把较早轮次的工具输出换成简短占位符，保留模型推理与最近几轮结果。
- **截断（Truncation）**：在合法的消息边界处丢弃最早的若干轮，保留原始用户任务。
- **模型摘要（Summarization）**：让模型把较早轮次总结成简短的交接摘要。

压缩是只影响本轮，还是同时改写后续轮次，区别就是普通的变量赋值：

```ts
// 仅影响本轮：生成更短的 context，保持 history 不变
const context = await session.view(history, turn, mask);

// 同时影响后续轮次：重新给 history 赋值
history = await session.remember(history, turn, compact);
```

更多细节见[核心概念](./concepts)。
