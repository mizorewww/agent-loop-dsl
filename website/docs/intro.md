---
id: intro
slug: /intro
title: 简介
description: 用小型、可组合的 TypeScript 函数表达、组合与评测编程 agent loop 和 context compaction。
---

`agent-loop-dsl` 是一个基于 [`pi-sdk`](https://github.com/earendil-works/pi) 的 TypeScript 工具库，用来把编程 agent 的 loop 与 context compaction 策略写成小型、可组合的函数。

只需几行代码，就能把一个常见的编程 harness（如 Pi、Codex、Claude Code、Gemini CLI 或 SWE-agent）表达为一个 **style**：

```ts title="my-style.ts"
import { agent, codexCompact, maskObservations } from "./src/dsl";

export default agent({
  view: maskObservations({ keepLast: 5 }),
  remember: codexCompact({ threshold: 0.9 }),
});
```

通过命令行工具 `dslh` 即可直接运行内置 style 或自定义 TypeScript 文件：

```bash
dslh --program my-style.ts --instruction task.md --cwd ./repo --log runs/demo
```

## 为什么需要 `agent-loop-dsl`

- **受控比较不同 harness**：所有 style 共用同一个模型客户端、同一份 system prompt 和同一组编程工具（`bash`、`read`、`edit`、`write`），从而单独隔离出 loop 结构与 compaction 策略的影响。
- **可组合的 loop 组件**：compaction、停止条件、工具暴露模式（`direct` 或 `codemode`）以及子 agent 调用都是普通 TypeScript 函数，可以直接串联或嵌套。
- **受控且可回放的执行边界**：程序只能通过宿主侧受控的 `io` 接口访问外部世界，所有运行天然具备 fuel 上限、结构化日志（`events.jsonl`、`summary.json`）以及确定性离线回放能力。

## 接下来读什么

- **[快速开始](./quickstart)**：安装依赖、配置 API 密钥，在本地小任务上跑通 `dslh --style pi`，并查看生成的日志。
- **[基础概念](./foundations)**：如果你刚开始接触编程 agent，可以先了解 agent loop、context window 与 compaction 的基本原理。
- **[编写自定义 Compaction](./guides/write-compaction)**：用 `defineCompaction`、token 触发器与运行时契约编写自己的 compaction step。
- **[改写 Loop](./changing-the-loop)**：替换单个 loop 角色（`think`、`stop`），或直接编写调度子 agent 的多阶段 `Program`。
- **[内置 Style](./styles)**：对比九种内置 harness style（`pi`、`codex`、`claude-code`、`swe-agent`、`swe-agent-bounded`、`gemini-cli`、`plan-execute`、`pi-codemode`、`swe-agent-codemode`）。
- **[API 参考](./reference/agent-and-core)**：查阅 `agent()` 配置项、内置 step 参数、`dslh` 命令行标志与日志字段说明。
