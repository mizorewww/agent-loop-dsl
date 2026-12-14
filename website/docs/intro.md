---
id: intro
slug: /intro
title: 简介
description: 用普通 TypeScript 读写编程 agent 循环。
---

从一次模型调用到下一次之间，编程 agent 到底做了什么？在 `agent-loop-dsl` 里，读完这一段 TypeScript 循环就能看明白：

```ts title="my-loop.ts"
import { start, toolCalls, type Program } from "./src/dsl";

const main: Program = async (task, run) => {
  const session = start(task, run);
  let history = [session.task];

  for (let turn = 1; ; turn++) {
    const reply = await session.query(history);
    if (session.isOverflow(reply)) {
      const smaller = await session.recover(history, turn);
      if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
      history = smaller;
      continue;
    }

    const results = await session.execute(reply, history, turn);
    history = [...history, reply, ...results];
    if (toolCalls(reply).length === 0) {
      return { messages: history, turns: turn, reason: "completed" };
    }
  }
};

export default main;
```

在仓库根目录运行：

```bash
bun src/cli.ts --program my-loop.ts --model glm-5.3-flash --instruction task.md --cwd ./repo --log runs/demo
```

正常一轮里，`query` 向模型要回复，`execute` 执行其中的工具调用，再把两者追加到 `history`。即使最后一轮回复只含文本，也会经过 `execute`，好让这一轮被记录下来。当 `toolCalls(reply).length === 0` 时返回 `"completed"`，这只说明模型不再请求工具，不代表测试已经通过。与 mini-swe-agent 靠终端里的显式提交指令结束不同，这里以模型不再调用工具作为停止信号。

只有当模型服务报告输入超过上下文窗口时，才进入 `recover` 尝试缩小 `history` 后重试；缩不小就以 `"context_overflow"` 结束。若不需要自定义分支，也可以选用快捷写法 `agent(spec)`。

[研究哲学](./research-philosophy)从一条测试日志出发，追踪临时遮盖如何影响下一次摘要的时机。

[用四组离线对照读懂循环](./guides/context-study)，观察同一条工具输出如何影响模型输入和历史记录。

接下来可以去[快速开始](./quickstart)跑一个小任务，在[改写 Loop](./changing-the-loop)里修改流程和历史，查看 11 种[内置 Style](./styles)，或查阅[API 参考](./reference/agent-and-core)。
