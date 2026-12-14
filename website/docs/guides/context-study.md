---
id: context-study
slug: /guides/context-study
title: 用四组对照读懂 Agent Loop
description: 沿着一次工具调用区分模型输入和历史记录，再用四组实验比较遮盖和摘要。
---

假设测试工具返回了一千行日志，其中一行指出 `a.ts` 有错误。六次工具调用后，模型还看得到这行吗？Agent 还保留着原文吗？这两个问题可以分别验证。

## 先看一轮，再改一个决定

读[标准循环](https://github.com/mizorewww/agent-loop-dsl/blob/main/src/styles/standard.ts)时，沿着四个变量往下看。

| 变量 | 要回答的问题 | 对应代码 |
| --- | --- | --- |
| `history` | 上轮留下了什么？ | 初始为 `[session.task]` |
| `context` | 这次给模型看什么？ | `await session.view(history, turn)` |
| `reply` | 模型决定做什么？ | `await session.query(context)` |
| `results` | 实际执行得到了什么？ | `await session.execute(reply, context, turn)` |

工具看到的输入和模型一致。执行结束后，把 `reply` 与全部 `results` 追加到原来的 `history`。这一步决定了哪份信息能继续保留。如果还要继续，`session.remember` 返回下一轮的历史。模型报告溢出时，循环跳过工具执行，用同一个记忆策略尝试恢复。

## 运行四组对照

在仓库根目录运行 [context-study.ts](https://github.com/mizorewww/agent-loop-dsl/blob/main/examples/context-study.ts)。脚本使用模拟模型和工具，无需密钥。

```bash
bun examples/context-study.ts
```

以下是实验中唯一变化的部分。四组共用同一任务、工具、脚本和 32,768 tokens 的策略窗口。

```ts
import { agent, maskObservations } from "../src/dsl";
import { rollingSummary } from "./rolling-summary";

const view = maskObservations({ keepLast: 5 });
const remember = rollingSummary;

export const conditions = {
  baseline: agent({}),
  mask:     agent({ view }),
  summary:  agent({ remember }),
  both:     agent({ view, remember }),
};
```

| 组别 | 日志在下一次请求中 | 日志在历史中 |
| --- | --- | --- |
| `baseline` | 全文 | 全文 |
| `mask` | 移出最近五条工具结果后只剩占位符 | 全文 |
| `summary` | 被划入旧消息后只剩摘要中的信息 | 旧消息被摘要替换 |
| `both` | 对尚未被摘要替换的工具结果做临时遮盖 | 旧消息被摘要替换，摘要模型能读到原文 |

读输出时，先比较 `baseline` 和 `mask` 的 `peakInput` 与 `finalHistory`。再比较 `summary` 和 `both`。`peakInput` 统计主模型请求的消息 token 估算峰值，`finalHistory` 统计最后保留的历史大小。`projections` 是临时改写次数，`compactions` 是历史改写次数，`summaryCalls` 单独统计摘要模型请求。

模拟模型不检查真实窗口上限，因此基线输入可能超过策略窗口。脚本固定了后续动作，只用于验证消息流。测成本和通过率时，需要固定模型、任务、采样与预算，分别运行各组，计入摘要请求成本并使用同一判分器。请求一旦不同，录制轨迹也会分叉，[回放](./record-and-replay)可能转为真实调用。

## 遮盖会影响摘要的时机吗？

这次脚本没有提供模型用量。`summary` 和 `both` 都调用了两次摘要。即使 `remember` 读取的是未经遮盖的历史，`windowUsed` 也可能参考经过 `view` 的请求用量。运行 `bun examples/trigger-study.ts` 可以在固定轨迹上切换这项输入，观察两组何时开始分叉。参见[研究哲学](../research-philosophy)。

## 下一次研究该改哪里

- 想改输入或记忆，先换 `view` 或 `remember`。[滚动摘要](./write-compaction)展示了如何直接返回新消息数组。
- 想让遮盖节省摘要成本，参考[混合策略](https://github.com/mizorewww/agent-loop-dsl/blob/main/examples/hybrid.ts)。它把遮盖结果写回历史。正常轮次里，如果遮盖后估算用量降到窗口的 60% 以内，就省去摘要请求。如果服务商已经报告溢出，即使估算偏低，仍会尝试摘要可切出的旧消息。
- 想改工具暴露方式，调整 [`tools`](../codemode)。想改采样、执行顺序、人工干预或停止条件，直接[改循环](../changing-the-loop)。

## 什么时候值得展开循环

一个实用的判断方法是先用一句话写出实验假设。如果只换了输入或保留的信息，用 `agent({ view, remember })` 就可以并排比较。一旦假设中出现“先做一次”“等这一批结束”或“只有……才停止”，把顺序和条件直接写进循环。

[计划执行](https://github.com/mizorewww/agent-loop-dsl/blob/main/src/styles/plan-execute.ts)把下面两行放在 `for` 之前。读者可以看出生成计划只执行一次，每轮复用同一份计划。把 `ask` 移进循环就变成了每轮重做计划的另一组实验，额外的模型请求也一目了然。

```ts
const plan = await session.ask(history, PLAN_PROMPT);
const view = [maskObservations({ keepLast: 8 }), showPlan(plan)];
```

[运行中追加指令](https://github.com/mizorewww/agent-loop-dsl/blob/main/examples/steering.ts)会先完成当前批次的工具调用，再判断是否可以结束。下面的第二个条件保证了还在排队的用户指令有机会进入下一轮。

```ts
if (toolCalls(reply).length === 0 && inbox.length === 0) {
  return { messages: history, turns: turn, reason: "completed" };
}
```

评审一个算法时，先看代码能否回答三个问题。哪一行决定下一次调用？哪一行决定哪些信息会消失？哪一行会产生额外成本？时间戳、日志与回放留给运行时。
