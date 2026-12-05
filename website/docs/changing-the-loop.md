---
id: changing-the-loop
title: 四个层次改写循环
sidebar_position: 5
---

许多智能体框架把外层循环固定在引擎类内部，只开放少量布尔开关。如果你想尝试每轮采样两个候选回复，或要求模型在退出前重跑测试，往往只能复制并修改框架源码。在 `agent-loop-dsl` 中，步骤、角色与完整智能体都是普通 TypeScript 函数，可按实验需要选择改动深度。本页所有示例均基于 `src/dsl.ts` 的公开导出，可通过类型检查并由 `dslh --program` 直接运行。

## 层次一：调整参数与组合步骤

最轻量的改动不需要编写控制流代码，只需调整内置步骤的数值阈值，或把多个步骤组合进 `agent({...})`。`init`、`view` 和 `remember` 都接收单个函数或函数数组。因此同一个智能体可以在 `view` 中遮盖旧输出，同时在 `remember` 中运行摘要压缩。仓库内置的八种风格都处于这一层，各自只写出与默认配置不同的几行。

如果你想试验新的压缩规则，可以用 `defineCompaction` 写一个简短步骤放进配置。下面的示例先收紧了 `maskObservations` 和 `piCompact` 的参数。接着它定义了在窗口超过 75% 时裁掉中间旧消息的 `dropOldNote` 步骤。数组按从左到右的顺序执行，排在后面的 `piCompact()` 会直接接收前一步裁剪后的结果。

```ts
import { agent, defineCompaction, maskObservations, pastWindow, piCompact } from "./dsl";

// 调整内置步骤参数，并同时启用视图遮盖与历史摘要
export const concisePi = agent({
  view: maskObservations({ keepLast: 4 }),
  remember: piCompact({ reserve: 8_000, keepRecent: 12_000 }),
});

// 定义一个新压缩步骤，并排在 piCompact 之前串联执行
const dropOldNote = defineCompaction({
  name: "keep-recent-half",
  ...pastWindow(0.75),
  rewrite: (msgs) => (msgs.length > 6 ? [msgs[0]!, ...msgs.slice(-5)] : msgs),
});

export const chainedAgent = agent({ remember: [dropOldNote, piCompact()] });
```

## 层次二：替换单个角色函数

如果你只想改变请求模型或执行工具的方式，保留其余主循环不变，可以单独替换五个角色中的一个函数。每个角色只有一个简短类型定义，例如 `Think` 接收当轮视图 `context` 并返回一条助手回复。只要新函数符合对应类型，溢出恢复、历史追加、事件统计和离线重放都会照常运行。

下面的 `careful` 智能体把默认的 `think: llm` 替换成两路采样的 `bestOfTwo`。每轮思考时，它对同一份上下文调用两次 `llm`，得到候选回复 `a` 和 `b`。随后它按一条简单规则挑出工具调用数不少于另一方的回复交给 `act`。在正式实验中，你可以把挑选规则换成打分提示词或语法检查，额外调用会自动计入燃料和成本。

```ts
import { agent, llm, piCompact, toolCalls, type Think } from "./dsl";

const bestOfTwo: Think = async (context, ctx) => {
  const a = await llm(context, ctx);
  const b = await llm(context, ctx);
  return toolCalls(a).length >= toolCalls(b).length ? a : b;
};

export const careful = agent({
  think: bestOfTwo,
  remember: piCompact(),
});
```

## 层次三：在角色内使用跨轮次状态改变控制流

有些改写需要在多轮之间记住状态，再据此决定继续还是停止。例如编程智能体常在修改文件后直接宣布完成，漏掉了重新运行测试这一步。要拦截这种过早退出，可以在角色内记录是否已执行过验证，并在首次准备停止时插入提示消息要求再跑一轮。

下面的 `verifyBeforeDone` 传入工厂函数 `agent(() => { ... })`，使每次运行拥有独立的布尔变量 `verified`。在 `stop` 中，只要回复还带有工具调用，函数就返回 `false` 继续循环。当模型首次给出无工具调用的回复时，`stop` 将 `verified` 设为 `true`，向 `t.messages` 追加重跑测试提示并返回 `false`。等到模型完成测试并第二次给出无工具调用的回复时，`stop` 才返回 `true` 结束任务。

```ts
import { agent, piCompact, toolCalls, user } from "./dsl";

export const verifyBeforeDone = agent(() => {
  let verified = false;
  return {
    remember: piCompact(),
    stop: (t) => {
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

## 层次四：不经 agent() 直接编写多阶段与子智能体程序

有些流程无法放进单一循环，例如先列计划、把各步派给独立子智能体执行、汇总结论后再做最终检查。这时可以跳过 `agent(...)`，直接编写符合 `Program` 类型的异步函数。`agent(...)` 只是返回 `Program` 的辅助函数，手写的 `Program` 在 `dslh`、`guard` 和容器评测中用同一种方式加载。在这一层，`styles.pi` 等内置风格和 `loop()` 都是普通函数，可顺序或循环调用。

在下面的 `planAndDelegate` 中，程序先用 `askInContext` 生成最多三步计划。接着它遍历每个步骤，把 `styles.pi` 当作子智能体调用并传入外层的 `run`。所有子智能体与父程序共用 `run.io`，因此共享同一份燃料配额和同一份重放日志。每次子智能体返回后，父程序丢弃其中间工具轨迹，只把最后一条回复记入 `notes`，最后调用一次 `loop(...)` 完成核验。

```ts
import {
  askInContext, direct, handoffMessage, llm, loop, maskObservations,
  noToolCalls, piCompact, runTools, styles, user, type Ctx, type Program,
} from "./dsl";

export const planAndDelegate: Program = async (task, run) => {
  const ctx: Ctx = {
    io: run.io,
    tools: run.tools ?? direct,
    system: "You are a coding agent.",
    window: run.window ?? 65_536,
    turn: 0,
    signal: run.signal,
  };
  const plan = await askInContext([user(task)], "Write a numbered plan with at most 3 steps. No tool calls.", ctx);
  const steps = plan.split("\n").filter((l) => /^\s*\d+[.)]/.test(l)).slice(0, 3);

  let notes = "";
  for (const step of steps) {
    const sub = await styles.pi!(
      `${task}\n\nOverall plan:\n${plan}\n\nDo ONLY this step: ${step}\nNotes so far:\n${notes}`,
      run,
    );
    const last = sub.messages.findLast((m) => m.role === "assistant");
    notes += `\n- ${step} -> ${last ? JSON.stringify(last.content).slice(0, 200) : "(no answer)"}`;
  }

  const final = [
    user(task),
    handoffMessage("delegation-notes", `Work done by sub-agents:${notes}\nVerify and finish.`, []),
  ];
  return loop(
    { view: maskObservations({ keepLast: 5 }), think: llm, act: runTools(), stop: noToolCalls, remember: piCompact() },
    final,
    ctx,
  );
};
```

## 用 dslh --program 加载外部文件

写好自定义 `.ts` 文件后，无需改动 `src/styles/`，直接运行 `dslh --program <file.ts>` 即可加载。在源码目录下用 `bun src/cli.ts` 启动时，文件可以用常规 `import` 导出 `export default` 的 `Program`。如果在没有源码目录的容器里使用编译后的 `dist/dslh`，可以改为导出工厂函数 `export const program = (dsl) => ...`。运行器会把整套 `src/dsl.ts` 导出对象作为 `dsl` 参数传入，无需运行期模块解析。下方示例还用 `d.bounded(...)` 把压缩后的上下文限制在窗口的 70% 以内（详见下一页[理论边界](./theory.md)）。

```ts
// my-agent.ts：无需运行期模块导入，可直接由编译后的 dslh 二进制加载
import type * as DSL from "./src/dsl";

export const program = (d: typeof DSL) =>
  d.agent({
    view: d.maskObservations({ keepLast: 4 }),
    remember: d.bounded(d.piCompact(), { limit: 0.7 }),
  });
```

```bash
bun --env-file=.env src/cli.ts \
  --program ./my-agent.ts \
  --instruction task.md \
  --cwd ./repo \
  --window 65536 \
  --log runs/custom
```

## 尚未实现的功能：运行时自我改写（Self-Modification）

以上四个层次的程序都是在运行开始前由研究者或外层搜索脚本写好的。让智能体在解题期间动态修改自身 `Program` 的“运行时自我改写”目前尚未实现。当前的 `World` 和 `IO` 没有开放读取或替换智能体自身代码的接口，工具调用只作用于 `--cwd` 目录。

未来的设计不会采用进程内猴子补丁（monkey-patching，即在运行中直接覆盖内存里的函数）。宿主计划提供 `proposeProgram(source)` 这类显式能力，先用 `tsc` 检查候选代码，并把编译错误作为普通错误返回给智能体修正。通过检查的程序只在任务之间或轮次之间的安全边界由外层程序切换。宿主随后可通过已录制的 `IOLog` 重放对比新旧候选版本，同时将评分器和预算留在宿主侧。
