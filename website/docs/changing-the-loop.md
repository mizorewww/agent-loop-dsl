---
id: changing-the-loop
title: 四个层次改写循环
sidebar_position: 5
---

早期的智能体框架往往把外层循环焊死在引擎内部，只留出几个配置文件字段供用户开关。一旦你想尝试“每次给出两个候选方案择优执行”或者“声称完工前强制跑一遍测试”，就不得不去复刻修改框架源码。在 `agent-loop-dsl` 中，因为步骤、角色和整个智能体都是带类型的普通 TypeScript 函数，你可以按需选择改动的深度。所有示例只依赖 `src/dsl.ts` 导出的公开函数，均可通过类型检查并由 `dslh --program` 直接加载运行。

## 层次一：调整参数与拼装步骤

最轻量的改动不需要写任何控制流逻辑，只需调整内置算子的阈值参数，或者把原本分散在不同产品里的步骤拼进同一个 `agent({...})` 配置。因为 `init`、`view` 和 `remember` 都接收 `Rewrite` 函数或数组，你可以同时在 `view` 里遮盖旧的工具输出，又在 `remember` 里放上按窗口比例触发的摘要或截断步骤。仓库内置的八种风格全部属于这一层次，每一种都只用几行声明描述它与默认编码智能体的差异。

如果你需要尝试一种全新的压缩规则，也可以调用 `defineCompaction` 写一个十几行的新步骤，再像搭积木一样放进 `agent` 配置中。下面这段代码先组合了更紧凑的视图遮盖与 `pi` 摘要参数，随后定义了一个在历史超过窗口 75% 时丢弃早期消息的简单算子，并把它排在 `remember` 数组前面。串联数组按从左到右的顺序执行，因此排在后面的 `piCompact()` 会直接看到前一步裁剪完的结果。

```ts
import { agent, defineCompaction, maskObservations, pastWindow, piCompact } from "./dsl";

// 直接调参与组合现有步骤：视图只留最近 4 条工具输出，窗口更早触发 pi 摘要
export const concisePi = agent({
  view: maskObservations({ keepLast: 4 }),
  remember: piCompact({ reserve: 8_000, keepRecent: 12_000 }),
});

// 自定义一个新步骤并与 piCompact 串联运行
const dropOldNote = defineCompaction({
  name: "keep-recent-half",
  ...pastWindow(0.75),
  rewrite: (msgs) => (msgs.length > 6 ? [msgs[0]!, ...msgs.slice(-5)] : msgs),
});

export const chainedAgent = agent({ remember: [dropOldNote, piCompact()] });
```

## 层次二：替换单个角色函数

当你想改变智能体“如何思考”或“如何执行工具”，而不想碰主循环的其余骨架时，可以单独写一个符合对应签名的函数传给 `agent({...})`。五个角色各自只有一行函数签名，例如 `Think = (context: Messages, ctx: Ctx) => Promise<AssistantMessage>` 接收当轮视图并返回一条模型回复。只要你的新函数遵守这个输入输出约定，上下文溢出恢复、历史记录追加、事件统计和录制重放都会照常运作。

下面的 `careful` 示例把默认的单次模型调用 `think: llm` 换成了两路采样的 `bestOfTwo`。每一轮思考时，它对同一份上下文连续发起两次模型请求，拿到候选回复 `a` 与 `b`，然后用一条玩具启发式规则挑选出包含更多工具调用的那条回复交给后续的 `act` 执行。在实际研究里，你同样可以把挑选规则换成另一次打分请求或语法检查，每次额外发起的 `llm` 调用都会自动计入总燃料与成本日志。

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

## 层次三：在角色内部引入跨轮次控制流

有些策略需要在多轮对话之间记住状态，并根据该状态改变循环的走向。比如编程智能体经常在改完代码后直接自信地宣布“已修复完毕”，却忘了重新跑一遍测试确认改动没有引入新错。要拦住这种提前交卷的行为，我们需要在角色内部保存一个布尔标志，并在模型准备停下时动态往历史里塞入一条追问消息，把循环拉回下一轮。

下面的 `verifyBeforeDone` 使用了工厂函数写法 `agent(() => { ... })`，确保每次运行任务都拥有独立的局部变量 `verified`。在 `stop` 角色里，只要模型的回复还带有工具调用，函数就正常返回 `false` 让循环继续。当模型首次不带工具调用准备结束时，`stop` 把 `verified` 置为 `true`，向 `t.messages` 追加一条要求再跑一遍测试的用户消息，并返回 `false` 阻止退出。只有等模型跑完验证并第二次给出无工具调用的总结回复时，`stop` 才会返回 `true` 真正结束任务。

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

## 层次四：绕开 agent() 编写完整的多阶段或子智能体程序

如果你要试验的架构根本不是单一主循环（例如“先制定总计划，再把每一步派发给独立的子智能体去干活，最后汇总结果做收尾检查”），你完全可以不调用 `agent(...)`，直接编写一个符合 `Program = (task, run) => Promise<Result>` 签名的异步函数。`agent(...)` 本身也只是返回一个 `Program` 的辅助函数，手写的 `Program` 在命令行、测试和容器评测里享有完全相同的地位。在这个层次上，内置风格（如 `styles.pi`）和底层的 `loop()` 函数都只是普通的可调用函数，你想按顺序调几次、在循环里套几层都可以。

下面的 `planAndDelegate` 展示了这种组合方式。程序先用 `askInContext` 让模型列出最多三步计划，接着遍历每个步骤，直接把 `styles.pi` 当作子智能体调用，并把外层的 `run` 原样传进去。由于子智能体与主程序共用同一个 `run.io`，它们会一起扣减同一份燃料预算，并按时间顺序写进同一份录制日志，可以直接离线重放。每个子智能体跑完后，主程序丢弃它冗长的中间排错过程，只把最后一条回复浓缩成一行笔记折叠回主线，最后调用一次标准 `loop(...)` 完成核验与收尾。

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

## 用 dslh --program 运行自定义文件

写好自定义程序后，无需改动仓库里的任何注册表，直接通过命令行参数 `--program <file.ts>` 即可加载运行。通过源码模式（`bun src/cli.ts`）运行时，文件可以直接 `export default` 一个 `Program`。如果你使用的是 `bun run build` 编译出来的独立二进制 `dist/dslh`，目标机器或容器里没有源码目录供 `import` 解析，此时可以改为导出工厂函数 `export const program = (dsl) => ...`。运行器会把整套 `src/dsl.ts` 命名空间作为参数注入进来，让外部脚本零依赖运行。

```ts
// my-agent.ts：零外部依赖写法，可直接被编译后的 dslh 二进制加载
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

## 尚未实现的能力：运行时自我改写（Self-Modification）

以上四个层次都是由人类研究者或外层搜索脚本在运行开始前写好 `.ts` 文件。智能体在解题过程中动态改写自身循环或压缩代码的“运行时自我改写”目前尚未实现。代码库当前没有向模型提供读取或替换自身 `Program` 的能力接口，运行中的智能体只能读写 `--cwd` 目标目录里的业务代码。

根据项目的设计规划，未来的受控自改写也会继续沿用现有的能力边界，不会开放任意猴子补丁（monkey-patching，即程序在运行中直接覆盖自身内存里的函数定义）。计划中的形态是在宿主侧增加一项显式能力（例如 `proposeProgram(source)`）：候选 TypeScript 源码先由宿主的 `tsc` 做静态类型与守卫性检查，编译报错作为普通错误结果返回给智能体修正。通过检查的新程序只在安全边界（如两个任务之间，或由外层元程序在两轮之间）切换生效。宿主随后可以利用录制下来的 `IOLog` 做配对重放对比，而评测打分器与总预算始终留在智能体无法触及的宿主一侧。
