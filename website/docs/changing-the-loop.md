---
id: changing-the-loop
slug: /changing-the-loop
title: 改写 Loop
description: 用 start() 直接改写循环：区分口头提醒与宿主强制测试、运行中追加指令或取消任务、串行工具、多候选采样、前置计划、子 Agent 委派及 agent(spec) 迁移。
---

用 `start()` 编写循环时，改写控制流只需要普通变量、`if` 分支和 `await` 调用（基础结构见[核心概念](./concepts)）。

## 口头提醒 vs. 宿主强制测试

`toolCalls(reply).length === 0` 只说明模型不再调用工具，不代表测试通过。不要把“提醒过一次”的状态命名为 `verified`。

### 仅作一次口头提醒（不是验证）

```ts
// 循环前声明 `let reminded = false;`，在 `history = [...history, reply, ...results];` 后：
if (toolCalls(reply).length === 0) {
  if (reminded) return { messages: history, turns: turn, reason: "completed" };
  reminded = true;
  history = [...history, user("Before finishing, run the tests and confirm they pass.", history)];
  history = await session.remember(history, turn, piCompact());
  continue;
}
```

模型下一轮仍可能不跑测试就直接口头回复，因此这只是提醒，不是校验。

### 宿主强制运行 `bun test` 后再结束

在退出分支中直接通过 `run.io.tool` 运行测试命令，仅当 `!check.isError` 时返回 `reason: "completed"`；失败时把输出作为 `user` 消息写回 `history`（不能直接塞入孤立的 `toolResult`）：

```ts title="enforced-test-check.ts"
import { piCompact, start, textOf, toolCalls, user, type Program } from "./src/dsl";

const main: Program = async (task, run) => {
  const session = start(task, run);
  let history = [session.task];

  for (let turn = 1; ; turn++) {
    const reply = await session.query(history);
    if (session.isOverflow(reply)) {
      const smaller = await session.recover(history, turn, piCompact());
      if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
      history = smaller;
      continue;
    }

    const results = await session.execute(reply, history, turn);
    history = [...history, reply, ...results];

    if (toolCalls(reply).length === 0) {
      const check = await run.io.tool(
        { type: "toolCall", id: `test-check-${turn}`, name: "bash", arguments: { command: "bun test" } },
        { assistant: reply, messages: history },
        run.signal,
      );
      if (!check.isError) return { messages: history, turns: turn, reason: "completed" };
      history = [...history, user(`Tests failed:\n${textOf(check)}\nFix the failures and try again.`, history)];
    }

    history = await session.remember(history, turn, piCompact());
  }
};

export default main;
```

```bash
dslh --model anthropic/claude-sonnet-4-5 --program enforced-test-check.ts --instruction task.md --cwd ./repo
```

注意两点：`!check.isError` 只保证该命令返回成功退出码，并非通用正确性证明（测试本身可能遗漏边界）；在 `--replay` 匹配前缀时，`run.io.tool` 会直接返回录制结果而**不会在磁盘上重新执行测试**。

## 运行中追加指令或取消任务

假设模型要读 `a.ts` 和 `b.ts`。读第一个文件时，用户补充说“比较这两个文件”。你希望模型拿到两份结果，再按新要求回答。这就是 **steering**。如果用户按下“停止”，宿主应立即发出取消信号，这就是 **abort**。

在仓库根目录运行[离线示例](https://github.com/mizorewww/agent-loop-dsl/blob/main/examples/steering-demo.ts)。模型和工具都按脚本返回，无需 API 密钥。

```bash
bun examples/steering-demo.ts
bun examples/steering-demo.ts --abort
```

第一条命令会打印第二次请求的消息顺序。最后一条 `user` 是补充指令。

```text
user → assistant → toolResult → toolResult → user
```

第二条命令在模型返回工具调用后、执行前取消，输出 `Tool calls started: 0`。`--abort` 是这个演示脚本的参数。

### 把补充指令放到下一轮

宿主为每次运行创建一个队列和一个取消控制器。下面的 `react` 是[示例中的 ReAct 循环](https://github.com/mizorewww/agent-loop-dsl/blob/main/examples/steering.ts)，第三个参数 `inbox` 由示例自己定义。

```ts
const inbox: string[] = [];
const controller = new AbortController();
const running = react("Read a.ts and b.ts.", { io, signal: controller.signal }, inbox);

// 收到补充指令时调用
inbox.push("Compare the two files.");

const result = await running;
```

读循环时只需要看两处。每轮在 `query` 前按到达顺序取一条指令。此时上一轮的 `remember` 已经结束，这条新消息能原样进入请求。

```ts
const instruction = inbox.shift();
if (instruction !== undefined) history = [...history, user(instruction, history)];
```

轮末先把回复和整批工具结果写入历史，再判断是否结束。即使模型只回复了文本，生成期间收到的指令也会让循环继续。

```ts
history = [...history, reply, ...results];
if (toolCalls(reply).length === 0 && inbox.length === 0) {
  return { messages: history, turns: turn, reason: "completed" };
}
```

这个时机参考了 Pi 1.8.0 的[指令队列](https://github.com/earendil-works/pi/blob/v1.8.0/packages/agent/src/agent.ts#L308-L351)和[轮末处理](https://github.com/earendil-works/pi/blob/v1.8.0/packages/agent/src/agent-loop.ts#L267-L310)。循环返回后再往队列里写入消息不会唤醒它，宿主需要发起下一次运行。

### 取消正在进行的工作

用户按下“停止”时，宿主调用 `controller.abort()`。`start` 把 `run.signal` 传给模型和工具。循环也在 `query` 返回后调用 `signal?.throwIfAborted()`，这样即使模型在取消后仍返回了工具调用，循环也不会启动这批工具。

取消时，`await running` 会抛出异常。宿主在 `catch` 中处理取消，其他错误继续向外抛出。`Result.reason` 的取值保持不变。已经启动的工具何时停止取决于它是否响应信号，已经写入的文件也不会自动回滚。需要停止写入时应立即取消，排队的补充指令要到下一轮才会生效。

## 串行执行工具调用

`session.execute` 支持传入 `{ parallel: false }`，强制单条回复中的多个工具按顺序执行：

```ts
const results = await session.execute(reply, context, turn, { parallel: false });
```

## 单轮采样两个候选回复

`session.query(context)` 不会提交轮次，因此可对同一 `context` 采样两次再择优执行（两次调用各自扣减 fuel，但 `session.execute` 仍只发出 1 条 `turn` 事件）：

```ts
const a = await session.query(context);
const b = await session.query(context);
if (session.isOverflow(a) || session.isOverflow(b)) {
  const smaller = await session.recover(history, turn, piCompact());
  if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
  history = smaller;
  continue;
}
const reply = toolCalls(a).length >= toolCalls(b).length ? a : b;
const results = await session.execute(reply, context, turn);
```

## 循环前生成计划并置顶

`session.ask(history, prompt)` 通过 `askInContext` 获取纯文本计划（禁工具、不发 `turn`），每轮拼在 `context` 头部；`session.remember` 可直接传数组：

```ts
const plan = await session.ask(history, "Before acting, write a short numbered plan. Do not call tools.");
const planNote = handoffMessage("plan", `Your plan:\n${plan}`, []);
// 循环内：
const context = [planNote, ...(await session.view(history, turn, maskObservations({ keepLast: 8 })))];
// ... query / execute / stop 之后：
history = await session.remember(history, turn, [piCompact(), reflectOnErrors(3)]);
```

## 委派子任务给其他 `Program`

内置 `styles` 都是 `Program`。透传同一个 `run` 即可共享 fuel、事件流与回放日志，只把简短摘要折回主线：

```ts
const rawPlan = await session.ask([session.task], "Write a numbered plan with at most 3 steps. Do not call tools.");
let notes = "";
for (const step of rawPlan.split("\n").filter((l) => /^\s*\d+[.)]/.test(l)).slice(0, 3)) {
  const sub = await styles.pi!(`${task}\n\nExecute ONLY: ${step}\nNotes:${notes}`, run);
  const last = sub.messages.findLast((m) => m.role === "assistant");
  notes += `\n- ${step} -> ${last ? textOf(last).slice(0, 200) : "(no reply)"}`;
}
let history = [session.task, handoffMessage("delegation-notes", `Done:${notes}\nVerify and finish.`, [session.task])];
// 随后照常进入主循环收尾
```

## 从 `agent(spec)` 迁移

| 旧 `agent(spec)` 字段 | 显式 `start()` 对应写法 |
| :--- | :--- |
| `system` / `tools` / `window` | `start(task, run, { system, tools, window })` |
| `agent(() => { ... })` 闭包状态 | `Program` 内的普通 `let` 变量 |
| `init` | 循环前调用 `session.ask(history, prompt)` 或任意前置逻辑 |
| `view` | `const context = await session.view(history, turn, rewrite)` |
| `think` | `await session.query(context)`（或直接调 `run.io.llm`） |
| `act` | `await session.execute(reply, context, turn, { parallel })` |
| `stop` | `if (...) return { messages: history, turns: turn, reason: "completed" };` |
| `remember` / 溢出恢复 | `session.remember(history, turn, rw)` 与 `session.recover(history, turn, rw)` |

`agent(spec)` 与 `loop()` 仍作为可选兼容快捷方式保留，详见[核心 API 参考](./reference/agent-and-core)。
