---
id: choose-and-combine-styles
slug: /guides/choose-and-combine-styles
title: 选择与组合 Style
description: 选择内置 harness style、调整 step 参数，并在 TypeScript 中组合 view 与 remember step。
---

一个 **style** 就是由 `agent(spec)` 构造出的 `Program`。你可以在命令行直接指定九种内置 style，调整内置 step 的阈值参数，或者在 `view` 与 `remember` 中串联多个 step：

```ts title="hybrid-style.ts"
import { agent, codexCompact, maskObservations, reflectOnErrors } from "./src/dsl";

export default agent({
  view: maskObservations({ keepLast: 6 }),
  remember: [
    codexCompact({ threshold: 0.85, maxTokens: 4_000 }),
    reflectOnErrors(3),
  ],
});
```

## 选择内置 Style

向 `dslh` 传入 `--style <name>`，无需编写任何 TypeScript 即可直接运行内置 style：

```bash
dslh --style codex --instruction task.md --cwd ./repo --window 65536 --log runs/codex
```

可以按任务对历史管理的需求选择起点：

- **`pi`**：接近窗口上限时增量更新摘要，同时原样保留最近约 20K token 的对话，适合作为通用默认项。
- **`swe-agent` / `swe-agent-bounded`**：在 `view` 阶段遮盖除最近 5 条以外的旧工具输出，不删除历史，也不产生额外模型调用（`swe-agent-bounded` 同时用 `bounded()` 将每轮 `view` 投影限制在 `0.9 * window` 以内）。
- **`codex`**：超过窗口 90% 时，仅保留真实用户消息与一段交接摘要。
- **`claude-code`**：接近窗口上限时生成 9 节结构化摘要，并通过 `io.readFile` 重新读取最近接触过的最多 5 个文件。
- **`gemini-cli`**：超过窗口 50% 时，用两轮自检把最早 70% 的消息折叠为 `<state_snapshot>` XML 快照。
- **`plan-execute`**：第 1 轮前先生成编号计划并在每轮 `view` 置顶，配合工具输出遮盖、`piCompact` 以及连续 3 次工具报错后的反思提示。
- **`pi-codemode` / `swe-agent-codemode`**：在 `pi` 或 `swe-agent` 的基础上启用 `codemode({ mode: "only" })`，让模型在 QuickJS 沙箱中用 JavaScript 批量调用工具。

完整的触发公式与保留内容对比表见[内置 Style](../styles)。

## 调整 Step 参数

每个内置 style 底层都只是一次对 step 工厂函数的调用。新建一个 `.ts` 文件即可自定义触发比例、保留预算或摘要长度上限：

```ts title="tuned-claude.ts"
import { agent, claudeCodeCompact } from "./src/dsl";

export default agent({
  window: 65_536,
  remember: claudeCodeCompact({
    maxFiles: 3,
    fileChars: 12_000,
    maxTokens: 3_000,
  }),
});
```

注意：命令行传入的 `--window` 与 `--tools` 优先级高于 `AgentSpec` 中的同名字段。

## 串联多个 `view` 与 `remember` Step

`init`、`view` 和 `remember` 都可以接收单个 `Rewrite` 或数组 `Rewrite[]`。传入数组时，各 step 按从左到右的顺序依次执行，前一步的输出作为下一步的输入：

```ts title="layered-style.ts"
import {
  agent, bounded, maskObservations, piCompact, plan, reflectOnErrors, showPlan,
} from "./src/dsl";

export default agent(() => {
  let currentPlan = "";
  return {
    init: plan((p) => { currentPlan = p; }),
    view: [
      maskObservations({ keepLast: 8 }),
      showPlan(() => currentPlan),
    ],
    remember: [
      bounded(piCompact({ reserve: 12_000, keepRecent: 16_000 }), { limit: 0.75 }),
      reflectOnErrors(3),
    ],
  };
});
```

在这个配置中：

1. `init` 在第 1 轮开始前请求模型生成一份简短计划。
2. 每一轮开始时，`view` 先遮盖较旧的工具输出，再把计划置顶展示给当轮模型请求，不改动底层保存的 `messages`。
3. 每一轮未结束时，`remember` 先执行套有 `bounded()` 上界保护的 `piCompact`，再在末尾连续出现 3 次工具报错时追加反思提示。

## 用 `--program` 运行自定义文件

`dslh --program <file.ts>` 支持两种导出写法：

1. **`export default` 导出**（适合在仓库目录下直接引用 `./src/dsl`）：

   ```ts title="from-repo.ts"
   import { agent, truncate } from "./src/dsl";
   export default agent({ remember: truncate({ threshold: 0.8, target: 0.5 }) });
   ```

2. **`export const program = (dsl) => ...` 工厂导出**（`dslh` 在运行时直接注入整个 DSL 模块，适合配合编译后的单文件 `dist/dslh` 在任意目录独立运行）：

   ```ts title="/tmp/standalone-style.ts"
   export const program = (d: typeof import("./src/dsl")) =>
     d.agent({
       view: d.maskObservations({ keepLast: 4 }),
       remember: d.codexCompact({ threshold: 0.85 }),
     });
   ```

使用以下命令启动任意一种文件：

```bash
dslh --program /tmp/standalone-style.ts --instruction task.md --cwd ./repo
```
