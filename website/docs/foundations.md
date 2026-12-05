---
id: foundations
slug: /foundations
title: 基础概念
description: 简明介绍编程 agent loop、context window 与 context compaction。
---

本页简要介绍 `agent-loop-dsl` 涉及的三个基础背景概念：agent loop、context window 与 context compaction。如果你已经熟悉编程 agent 的工作原理，可以直接跳到[快速开始](./quickstart)或[选择与组合 Style](./guides/choose-and-combine-styles)。

## Agent Loop

编程 agent 是语言模型在 loop 中反复调用外部工具（`bash`、`read`、`edit`、`write`）直到完成任务的过程：

```ts
// 一次 4 轮编程任务的执行轨迹：
// Turn 1: [user(task)] -> 模型调用 read("src/app.ts") -> 追加工具返回结果
// Turn 2: [..., reply1, result1] -> 模型调用 edit("src/app.ts") -> 追加工具返回结果
// Turn 3: [..., reply2, result2] -> 模型调用 bash("bun test") -> 追加工具返回结果
// Turn 4: [..., reply3, result3] -> 模型给出总结且不再调用工具 -> loop 结束
```

在每一轮（turn）中，harness 把当前消息列表 `messages` 发送给模型，执行模型请求的工具调用，再把模型回复与工具输出一并追加回 `messages`，循环往复直到满足停止条件。

## Context Window 与 Token

语言模型以 **token** 为单位处理文本（英文与代码通常约 3.5 到 4 个字符折合 1 个 token），每次请求受限于固定的 **context window** 上限（例如 `65_536` 或 `131_072` token）。

由于模型本身无状态，每一轮都需要把当前保留的历史消息重新发给服务端：

- 读取的文件内容、测试日志与报错堆栈会不断堆积在 `messages` 中。在跨文件编程任务里，工具输出往往占总输入 token 的 80% 以上。
- 当 `messages` 的前缀在相邻轮次间保持完全一致时，模型服务商可以直接复用提示词缓存前缀（`cacheRead`），大幅降低推理延迟与计费单价。
- 一旦 `messages` 加上 system prompt 与工具声明超过模型的 context window，服务端就会拒绝请求，除非提前缩短旧历史。

## Context Compaction

**Context compaction** 是对 `messages` 进行筛选、遮盖、截断或摘要，使 agent 能在有限窗口内持续推进长任务的机制。主流编程 harness 通常采用三类做法：

- **观测遮盖（Observation Masking）**：将较早轮次的工具输出替换为单行占位说明（如 `Old environment output: (142 lines omitted)`），保留模型的推理过程与最近几轮的完整输出。
- **截断（Truncation）**：在合法的消息边界处丢弃最早的若干轮对话，同时在顶部固定保留原始用户任务。
- **模型摘要（Summarization）**：调用语言模型将较早的历史归纳为结构化交接摘要，必要时再附上最近几轮对话或刚编辑过的文件内容。

在 `agent-loop-dsl` 中，这三类操作都具有完全相同的函数类型 `Rewrite`。你可以把同一个 `Rewrite` 放进 `view`（仅对当轮模型请求做临时投影），也可以放进 `remember`（永久改写已保存的历史）。两者的区别详见[核心概念](./concepts)。
