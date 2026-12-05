---
id: changing-the-loop
slug: /changing-the-loop
title: 改写 Loop
description: 替换 think、stop、act 角色，在闭包中保存单次运行状态，或直接编写调度子 agent 的完整 Program。
---

除了配置 `view` 和 `remember`，你还可以替换 `agent()` 中的其他 loop 角色（`think`、`act`、`stop`、`init`），或者绕开 `agent()` 直接编写多阶段 `Program`：

```ts title="verify-before-done.ts"
import { agent, piCompact, toolCalls, user } from "./src/dsl";

export default agent(() => {
  let verified = false;
  return {
    remember: piCompact(),
    stop(t) {
      if (toolCalls(t.reply).length > 0) return false;
      if (verified) return true;
      verified = true;
      t.messages.push(
        user("Before finishing: run the tests once more and confirm they pass.", t.messages),
      );
      return false;
    },
  };
});
```

## 结束前强制跑一遍验证（`stop`）

默认情况下，只要模型在回复中未发出工具调用（`noToolCalls`），`agent()` 就会立刻结束。向 `agent(() => ({ ... }))` 传入工厂函数，可以在每次运行启动时创建独立的闭包状态。

在上面的 `verify-before-done.ts` 中：

1. 当模型发出工具调用时，`stop(t)` 返回 `false`，loop 照常继续。
2. 当模型第一次不带工具调用准备收尾时，`verified` 为 `false`：`stop` 将 `verified` 置为 `true`，向 `t.messages` 追加一条要求重跑测试的用户消息，并返回 `false` 让 loop 经过 `remember` 进入下一轮。
3. 待模型跑完测试并再次不带工具调用回复时，`verified` 已为 `true`，loop 正常返回 `reason: "completed"`。

## 替换模型的决策方式（`think`）

`think` 的类型为 `(context: Messages, ctx: Ctx) => Promise<AssistantMessage>`。默认实现 `llm` 用 `ctx.system` 与当前声明的工具发起一次模型请求。

你可以包装 `llm`，在同一轮采样多个候选回复并按规则择优：

```ts title="best-of-two.ts"
import { agent, llm, piCompact, toolCalls, type Think } from "./src/dsl";

const bestOfTwo: Think = async (context, ctx) => {
  const a = await llm(context, ctx);
  const b = await llm(context, ctx);
  // 优先选择继续调用工具推进任务的候选回复
  return toolCalls(a).length >= toolCalls(b).length ? a : b;
};

export default agent({
  think: bestOfTwo,
  remember: piCompact(),
});
```

两次 `llm` 调用都经过 `ctx.io.llm`，因此都会计入 `summary.json`、扣减同一次运行的 fuel，并支持确定性离线回放。

## 改为串行执行工具（`act`）

`act` 默认使用 `runTools()`，当单条回复包含多个工具调用时会通过 `Promise.all` 并行执行（本地工具如 `codemode` 或声明了 `executionMode: "sequential"` 的工具除外）。如需强制所有工具按顺序逐个执行，传入 `parallel: false`：

```ts title="sequential-tools.ts"
import { agent, piCompact, runTools } from "./src/dsl";

export default agent({
  act: runTools({ parallel: false }),
  remember: piCompact(),
});
```

## 在多个阶段间共享状态（`init` 与 `view`）

当前置阶段生成的数据需要被后续阶段读取时，同样使用 `agent(() => ...)` 闭包。内置的 `plan-execute` style 在 `init` 阶段生成编号计划，并在每轮 `view` 顶部固定展示该计划：

```ts title="plan-first.ts"
import {
  agent, maskObservations, piCompact, plan, reflectOnErrors, showPlan,
} from "./src/dsl";

export default agent(() => {
  let currentPlan = "";
  return {
    init: plan((p) => { currentPlan = p; }),
    view: [maskObservations({ keepLast: 8 }), showPlan(() => currentPlan)],
    remember: [piCompact(), reflectOnErrors(3)],
  };
});
```

## 直接编写完整 `Program`（子 Agent 委派与折叠）

`agent()` 本身只是一个返回 `Program` 的辅助构造函数：

```ts
type Program = (task: string, run: Run) => Promise<Result>;
```

当单层循环不够用时，你可以直接实现 `Program`。因为所有内置 `styles` 也是 `Program`，主程序可以把子任务交给 `styles.pi`（或任意自定义 style）执行，直接透传同一个 `run` 对象以共享 fuel 预算与回放日志，丢弃子 agent 冗长的中间过程，仅把结论折回主线，最后把 `loop()` 当作普通函数调用完成收尾验证：

```ts title="plan-and-delegate.ts"
import {
  askInContext, direct, handoffMessage, llm, loop, maskObservations,
  noToolCalls, piCompact, runTools, styles, user,
  type Ctx, type Program,
} from "./src/dsl";

export const planAndDelegate: Program = async (task, run) => {
  const ctx: Ctx = {
    io: run.io,
    tools: run.tools ?? direct,
    system: "You are an autonomous coding agent.",
    window: run.window ?? 65_536,
    turn: 0,
    signal: run.signal,
  };

  const rawPlan = await askInContext(
    [user(task)],
    "Write a numbered plan with at most 3 steps. Do not call tools.",
    ctx,
  );
  const steps = rawPlan
    .split("\n")
    .filter((line) => /^\s*\d+[.)]/.test(line))
    .slice(0, 3);

  let notes = "";
  for (const step of steps) {
    const subPrompt = `${task}\n\nOverall plan:\n${rawPlan}\n\nExecute ONLY this step: ${step}\nNotes so far:\n${notes}`;
    const sub = await styles.pi!(subPrompt, run);
    const lastReply = sub.messages.findLast((m) => m.role === "assistant");
    const summary = lastReply ? JSON.stringify(lastReply.content).slice(0, 200) : "(no reply)";
    notes += `\n- ${step} -> ${summary}`;
  }

  const finalMessages = [
    user(task),
    handoffMessage("delegation-notes", `Completed by sub-agents:${notes}\nVerify and finish.`, []),
  ];
  return loop(
    {
      view: maskObservations({ keepLast: 5 }),
      think: llm,
      act: runTools(),
      stop: noToolCalls,
      remember: piCompact(),
    },
    finalMessages,
    ctx,
  );
};

export default planAndDelegate;
```

直接通过 `dslh --program plan-and-delegate.ts --instruction task.md --cwd ./repo` 即可运行。
