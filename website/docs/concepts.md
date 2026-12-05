---
id: concepts
title: 核心概念与循环结构
sidebar_position: 2
---

`agent-loop-dsl` 中的智能体没有隐藏的全局变量，也不使用类继承体系。代码围绕三个问题展开：程序如何接触外部世界，单轮循环如何流转消息，以及小步骤如何拼成风格。核心定义只有四项：入口函数 `Program`、外部调用接口 `IO`、主循环 `loop` 和消息重写函数 `Rewrite`。顶层的 `src/dsl.ts` 将这些类型和所有内置步骤统一导出。

## 程序签名与能力边界（World、IO 与 guard）

在系统安全领域，“能力”（capability）指由宿主从外部传入的函数或对象引用。一段代码拿到了哪些函数引用，就只能执行哪些外部动作。在 `src/core/types.ts` 中，完整智能体都写成 `Program` 异步函数。它接收任务字符串 `task` 和运行句柄 `run`，返回最终消息列表、执行轮数和退出原因。

智能体自身不直接导入网络库或文件系统模块，访问外部世界的唯一入口是 `run.io`。`io` 底层封装的是 `src/pi.ts` 实现的 `World` 接口，只包含三项外部操作。`llm` 向语言模型发送请求，`tool` 执行模型发出的工具调用，`readFile` 则供压缩代码按路径直接读取当前磁盘文件。

```ts
// 节选自 src/core/types.ts
export interface World {
  llm(req: LLMRequest, signal?: AbortSignal): Promise<AssistantMessage>;
  tool(call: ToolCall, ctx: ToolContext, signal?: AbortSignal): Promise<ToolResult>;
  readFile(path: string, signal?: AbortSignal): Promise<string | undefined>;
  model: Model<Api>;
  tools: readonly ToolInfo[];
}

export type Program = (task: string, run: Run) => Promise<Result>;
```

启动智能体前，宿主会调用 `src/core/run.ts` 中的 `guard` 函数，把 `World` 包装成 `IO` 对象。无论上层控制流怎么写，每次模型请求、工具执行、文件读取和脚本调用都必须经过 `guard`。每经过一次调用，`guard` 就扣减 1 点“燃料”（`fuel`，默认上限 `3000`，耗尽时抛出 `OutOfFuel` 异常）。`guard` 还会发出带类型的事件供日志和 `tally()` 汇总统计，并把请求和响应存入 `IOLog` 数组。在容器基准测试中，测试打分脚本运行在 `IO` 接口之外，智能体代码无法读取或修改评分器。

所有外部调用统一经过 `guard`，也让系统直接支持确定性的录制与重放。传入先前录下的 `IOLog` 后，`guard` 会把每次请求与下一条已完成（`done`）的记录比对（中途异常中断的未完成记录不会匹配）。只要内容一致，它就直接返回已保存的响应，不访问网络也不执行终端命令。比对时会自动忽略消息上的时间戳字段，因此隔天重放也能正常匹配。

一旦你修改了压缩规则并导致某次请求与日志不一致，`guard` 就会从那一步起切回真实 `World` 继续执行。`pi-sdk` 在估算词元数时，会对比消息时间戳与最近一次模型回复的时间戳来选定用量基准。为此，`src/lib/msg.ts` 中的 `stampAfter` 用递增整数给新插入的消息编号，不读取真实系统时钟，从而保持重放时的触发判断一致。

```ts
// 使用 guard 录制一次运行，随后在离线状态下重放
const recorded: IOLog = [];
const liveIO = guard(world, { fuel: 3000, record: recorded });
const firstRun = await myProgram("修复登录空指针异常", { io: liveIO, window: 65_536 });

const replayIO = guard(world, { fuel: 3000, replay: recorded });
const secondRun = await myProgram("修复登录空指针异常", { io: replayIO, window: 65_536 });
```

## 五个角色的主循环（loop.ts）

大多数编程智能体都由 `src/loop.ts` 中的 `loop` 函数驱动。这里的“对话记录”（transcript，类型为 `Messages`）是一个按时间排列的数组。它依次存放用户任务、助手回复（含工具调用）以及工具返回结果。每执行一轮（turn），消息都会按顺序经过 `view`、`think`、`act`、`stop` 和 `remember` 五个角色函数。

一轮开始时，`view` 先根据完整历史生成当轮要发给模型的上下文 `context`。接着 `think` 把 `context` 发给模型拿到回复 `reply`，再由 `act` 执行其中的工具调用并产出 `results`。主循环把 `reply` 和 `results` 追加到 `messages` 后，调用 `stop` 检查任务是否完成。如果 `stop` 返回 `false`，循环就调用 `remember` 更新 `messages` 并进入下一轮。

```ts
// 对话记录 Messages 在一轮循环前后的具体内容示例
const messagesBeforeTurn = [
  { role: "user", content: "修复 auth.ts 中的空指针报错", timestamp: 1 },
];

// 经过 think 与 act 追加后，若下一轮模型回复不再包含 toolCall，stop 即判定完成
const messagesAfterTurn = [
  { role: "user", content: "修复 auth.ts 中的空指针报错", timestamp: 1 },
  { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "bun test" } }], timestamp: 2 },
  { role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "FAIL auth.test.ts" }], timestamp: 3 },
];
```

```mermaid
flowchart LR
  M["messages（完整对话记录）"] --> V["1. view（生成本轮视图）"]
  V --> T["2. think（调用模型生成回复）"]
  T -->|"上下文溢出"| O["remember（overflow: true）"]
  O --> V
  T -->|"正常返回"| A["3. act（执行工具调用）"]
  A --> C["追加 reply 与 results"]
  C --> S{"4. stop（是否结束？）"}
  S -->|"true"| R["返回 completed"]
  S -->|"false"| M2["5. remember（整理并写回历史）"]
  M2 --> M
```

下面是 `src/loop.ts` 的完整源码，其中有两个影响运行行为的细节。底层客户端平时会自动重试临时网络错误，但如果请求超出了模型的物理窗口上限（`isContextOverflow`），主循环会立即传 `overflow: true` 调用 `remember` 压缩。若连续溢出超过两次，或压缩后词元数没有减少，循环就返回 `reason: "context_overflow"` 退出。另外，`remember` 排在 `stop` 之后，因此最后一轮模型给出答复后程序直接返回，不会多跑一次压缩。

```ts
// src/loop.ts
export interface Roles { view: Rewrite; think: Think; act: Act; stop: Stop; remember: Rewrite }

export async function loop(r: Roles, messages: Messages, ctx: Ctx): Promise<Result> {
  let overflows = 0;
  for (let turn = 1; ; turn++) {
    ctx.turn = turn;
    const context = await r.view(messages, ctx);
    const reply = await r.think(context, ctx);

    if (isContextOverflow(reply, ctx.io.model.contextWindow)) {
      const compacted = await r.remember(messages, { ...ctx, overflow: true });
      if (++overflows > 2 || messageTokens(compacted) >= messageTokens(messages)) return { messages, turns: turn, reason: "context_overflow" };
      messages = compacted;
      continue;
    }

    overflows = 0;
    const results = await r.act(reply, { ...ctx, context });
    messages = [...messages, reply, ...results];
    ctx.io.emit({ type: "turn", turn, reply, results });

    if (r.stop({ reply, results, messages, turn })) return { messages, turns: turn, reason: "completed" };
    messages = await r.remember(messages, ctx);
  }
}
```

## Rewrite：放在 view 是临时投影，放在 remember 是永久改写

在各个角色里，`view`、`remember` 和首轮前的初始化步骤 `init` 共用同一个 `Rewrite` 函数类型。一个 `Rewrite` 接收当前消息数组 `msgs` 和上下文 `ctx`，返回处理后的新消息数组。它是做只对当轮生效的只读“投影”（projection），还是永久覆盖历史，取决于放在哪个槽位。每次调用前，`agent(spec)` 都会把 `ctx.phase` 设为对应阶段名，方便日志区分投影与永久压缩。

把 `Rewrite` 放进 `view` 时，返回值只赋给当轮的局部变量 `context`。模型在这一轮只看到过滤后的消息，而主循环里的 `messages` 原数组保持完整，后续轮次与会话日志仍保留全部原文。把同一个 `Rewrite` 放进 `remember` 时，主循环会用返回值覆盖 `messages` 变量。一旦旧消息在 `remember` 中被删掉或替换成摘要，后续所有轮次就再也看不到那些原文了。

```ts
import { agent, maskObservations, truncate } from "./dsl";

// 放在 view（只读投影）：每次请求模型时隐藏较早的工具输出，但 messages 原数组保持完整
export const maskedOnly = agent({
  view: maskObservations({ keepLast: 5 }),
});

// 放在 remember（永久改写）：超过窗口 80% 时，从 messages 中删掉旧消息，只保留约 50%
export const truncatedHistory = agent({
  remember: truncate({ threshold: 0.8, target: 0.5 }),
});
```

## 用 agent(spec) 从小步骤组装风格

大多数编程智能体的模型调用、工具执行和停止条件完全一致。为了省去重复的模板代码，`src/agent.ts` 中的 `agent(spec)` 为每个槽位提供了默认实现。它默认启用 `CODING_AGENT` 系统提示词，并以 `direct` 模式直接声明四个工具。在循环角色上，`think`、`act`、`stop` 分别默认为 `llm`、`runTools()` 和 `noToolCalls`，而 `init`、`view`、`remember` 默认原样返回输入消息。

有了这组默认项，代码库把具体逻辑拆成 `src/steps/`（步骤）和 `src/styles/`（风格）两层。每个步骤只做一件事，例如遮盖旧工具输出的 `maskObservations`、在窗口快满时生成摘要的 `piCompact`，或连续三次工具报错后追加提醒的 `reflectOnErrors`。`init`、`view` 和 `remember` 都可以传入函数数组，按从左到右的顺序把上一步的输出传给下一步。一种风格就是挑几个步骤传给 `agent(spec)` 构造出的 `Program`。

如果多个步骤需要在同一次运行期间共享可变状态，可以改传工厂函数 `agent(() => spec)`。每次开始新任务时，运行器都会重新调用该工厂，在闭包里创建独立的局部变量。这样即使并发运行多个任务，状态也不会互相干扰。在下面的 `src/styles/plan-execute.ts` 中，变量 `current` 保存 `init` 生成的计划供每轮 `view` 置顶显示，而 `remember` 则串联运行 `piCompact()` 和 `reflectOnErrors(3)`。

```ts
// src/styles/plan-execute.ts
export default agent(() => {
  let current = "";
  return {
    init: plan((p) => (current = p)),
    view: [maskObservations({ keepLast: 8 }), showPlan(() => current)],
    remember: [piCompact(), reflectOnErrors(3)],
  };
});
```
