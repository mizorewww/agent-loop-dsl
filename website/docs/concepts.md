---
id: concepts
title: 核心概念与循环结构
sidebar_position: 2
---

一个智能体程序在 `agent-loop-dsl` 里没有隐藏的全局状态，也没有复杂的类继承体系。整个系统围绕三个问题组织代码：程序通过什么接口接触外部世界，单轮循环如何把对话历史交给模型并写回结果，以及如何把零散的小步骤组装成完整的运行风格。理解 `Program`、`IO`、`loop` 和 `Rewrite` 这四个核心类型之后，你就可以直接读懂 `src/` 下的全部源码。仓库顶层的 `src/dsl.ts` 把这组类型与内置步骤统一导出在同一个命名空间下。

## 程序签名与能力边界（World、IO 与 guard）

在操作系统和安全工程里，“能力”（capability）指一个由宿主显式传入的对象引用：代码拿到了哪些函数引用，就只能做哪些外部操作。在 `src/core/types.ts` 中，一个完整的智能体程序定义为 `Program = (task: string, run: Run) => Promise<Result>`，它接收任务文本和运行上下文 `run`，最终返回留存的消息列表、执行轮数和退出原因。程序自身不直接导入网络库或文件系统模块，它能触碰外部世界的唯一通道是 `run.io`。底层真实环境由 `World` 接口实现（见 `src/pi.ts`），只提供三项外部动作：调用语言模型的 `llm`、执行单个工具调用的 `tool`，以及按路径读取当前文件文本的 `readFile`。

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

在把 `World` 交给智能体程序之前，宿主会先调用 `src/core/run.ts` 里的 `guard(world, options)` 把它包成 `IO` 对象。`guard` 就像大楼入口处的唯一闸机：无论上层循环怎么写，每一次模型请求、工具执行、文件读取和代码模式脚本都必须从这里经过。闸机在每次调用时扣减一点“燃料”（`fuel`，当前默认值为 `3000`，耗尽时抛出 `OutOfFuel` 异常），向外部发出带类型的事件（用于实时日志和 `tally()` 汇总统计），并把请求与返回值写入 `IOLog` 数组。因为评测打分器运行在外部容器框架里，不在 `IO` 接口中暴露，任何智能体程序都无法从代码层面接触或篡改评分逻辑。

这套设计顺带实现了确定性录制与重放（record and replay）。当你把上一次录制下来的 `IOLog` 传给 `guard` 的 `replay` 参数时，只要当前程序发出的请求与日志里的记录一致（比较时会自动忽略消息上的时间戳字段），`guard` 就会直接返回当年录下的结果，不发起真实网络请求，也不真正执行终端命令。一旦你修改了某个压缩步骤，重放器会在改动首次引发不同请求的那一刻自动切回真实环境继续运行。为了保证重放在跨天运行时触发完全一致的压缩判断，`src/lib/msg.ts` 中的 `stampAfter` 使用单调递增的整数给新插入的消息打时间戳，避免混入系统的当前时钟。

```ts
// 使用 guard 录制一次运行，再在离线状态下完整重放
const recorded: IOLog = [];
const liveIO = guard(world, { fuel: 3000, record: recorded });
const firstRun = await myProgram("修复登录空指针异常", { io: liveIO, window: 65_536 });

const replayIO = guard(world, { fuel: 3000, replay: recorded });
const secondRun = await myProgram("修复登录空指针异常", { io: replayIO, window: 65_536 });
```

## 五个角色的主循环（loop.ts）

绝大多数编程智能体的外层逻辑都由 `src/loop.ts` 中的 `loop(roles, messages, ctx)` 驱动。这里把“对话记录”（transcript，类型名 `Messages`，即按时间排列的用户消息、模型回复与工具结果数组）的流转拆成五个职责单一的函数角色：`view`、`think`、`act`、`stop` 和 `remember`。每一轮开始时，`view` 先根据完整历史生成本轮要给模型看的上下文，随后 `think` 把这份上下文发给模型拿到一条回复 `reply`，再由 `act` 执行回复里的工具调用并拿到结果数组 `results`。主循环把 `reply` 和 `results` 追加到 `messages` 末尾后，会先调用 `stop` 判断是否可以交卷。如果任务还没结束，循环最后调用 `remember` 整理 `messages` 并进入下一轮。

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

下面是 `src/loop.ts` 的完整源码，没有任何省略。阅读这段代码时可以留意两个细节：第一，当真实模型接口报错提示输入超出了物理上下文窗口（`isContextOverflow`）时，循环会跳过普通网络重试，直接把 `overflow: true` 传给 `remember` 触发一次紧急压缩。如果连续溢出超过两次，或者压缩后词元数根本没有变少，循环就以 `context_overflow` 状态体面退出。第二，`remember` 放在 `stop` 判断之后执行，因此当模型在最后一轮给出最终答复且不再调用工具时，程序直接返回结果，不会在已经做完的任务末尾白白多花一次压缩调用。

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
      if (++overflows > 2 || tokens(compacted) >= tokens(messages)) return { messages, turns: turn, reason: "context_overflow" };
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

## Rewrite：放在 view 是投影，放在 remember 是改写

在五个角色里，`view` 和 `remember`（以及循环启动前的初始化钩子 `init`）共享完全相同的函数类型：`type Rewrite = (msgs: Messages, ctx: Ctx) => Messages | Promise<Messages>`。一个 `Rewrite` 只是接收当前消息数组和上下文 `ctx`，然后返回一个处理后的消息数组。真正决定它是“临时遮挡”还是“永久删除”的，是你在配置智能体时把它放进了哪一个槽位。`ctx.phase` 会标明当前处于 `"init"`、`"view"` 还是 `"remember"` 阶段，供日志与统计区分。

这可以用阅读纸质笔记本打个比方。把一个 `Rewrite` 放进 `view`，就像在翻看笔记本时垫上一张镂空遮光片：模型在这一轮只看见遮光片露出来的近期内容，但笔记本原件（`loop` 里的变量 `messages`）一字未改，后续轮次或运行结束后的会话日志依然保有全部原始输出。把同一个 `Rewrite` 放进 `remember`，则相当于用剪刀把旧页面剪掉，贴上一页浓缩摘要：变量 `messages` 本身被返回值覆盖，被删掉的旧消息对后续所有轮次都彻底消失了。

```ts
import { agent, maskObservations, truncate } from "./dsl";

// 放在 view：每次请求模型时隐藏 5 轮以前的工具输出，但完整对话记录原封不动
export const maskedOnly = agent({
  view: maskObservations({ keepLast: 5 }),
});

// 放在 remember：当历史超过窗口 80% 时，直接从对话记录里裁掉最老的消息，只留约 50%
export const truncatedHistory = agent({
  remember: truncate({ threshold: 0.8, target: 0.5 }),
});
```

## 用 agent(spec) 从原子步骤组装风格

如果每次写一个智能体都要手动把五个角色填齐，代码会非常啰嗦，因为大多数编程智能体的思考、行动和停止方式其实一模一样。`src/agent.ts` 提供的 `agent(spec)` 为每个槽位配好了标准默认值：默认系统提示词 `CODING_AGENT` 指示模型使用四个工具独立完成任务并在结束时不发工具调用，而 `tools` 默认采用直接暴露四个工具的 `direct`。在循环角色上，`think` 默认是用当前视图请求模型的 `llm`，`act` 默认是并行或按序执行工具的 `runTools()`，`stop` 默认是检查回复不含工具调用的 `noToolCalls`。至于负责改写消息的 `init`、`view` 和 `remember`，默认都是原样返回输入消息数组的空操作。

有了这组默认值，代码库把具体组件分成了两层：`steps`（步骤，位于 `src/steps/`）和 `styles`（风格，位于 `src/styles/`）。一个“步骤”是完成单一小任务的构建块，比如遮盖旧输出的 `maskObservations`、连续出错三次后追加提醒的 `reflectOnErrors`，或者用模型生成交接摘要的 `codexCompact`。`init`、`view` 和 `remember` 都支持传入 `Rewrite` 数组，`agent(spec)` 会按从左到右的顺序把上一个函数的输出传给下一个函数。而一种“风格”就是挑几个现成步骤填进 `agent(spec)` 导出的 `Program`，通常只有寥寥数行。

当某种风格需要在同一次运行的不同角色之间共享可变状态时，`agent` 还接受一个返回配置对象的工厂函数 `agent(() => spec)`。每次执行任务时，`agent` 都会重新调用这个工厂函数，从而在闭包里创建一份干净的私有变量，多次并发或连续运行之间绝不会互相污染。下面的 `src/styles/plan-execute.ts` 就用局部变量 `current` 在 `init`（先生成编号计划）和 `view`（每轮把计划钉在视图最顶部）之间传递文本，同时在 `view` 和 `remember` 里各串联了两个步骤。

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
