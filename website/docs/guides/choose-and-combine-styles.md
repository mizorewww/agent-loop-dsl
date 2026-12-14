---
id: choose-and-combine-styles
slug: /guides/choose-and-combine-styles
title: 选择与组合 Style
description: 选择内置 style、理解覆盖规则，并在单个显式 TypeScript Program 中组合投影与压缩。
---

可以直接用命令行运行任意一种内置 style（`--model` 必填）：

```bash
dslh --style codex --model anthropic/claude-sonnet-4-5 --instruction task.md --cwd ./repo --window 65536 --log runs/codex
```

十一种内置 style 速览（完整对比与阈值见[内置 Style](../styles)）：

- **基线**：`none`（零压缩对照）、`truncate`（超 80% 窗口无模型截断到约 50%）。
- **摘要压缩**：`pi`（通用默认，增量摘要 + 留近 20K）、`codex`（90% 留用户消息 + 交接摘要）、`claude-code`（9 节摘要 + 重读近期 5 文件）、`gemini-cli`（50% 两轮自检 XML 快照）。
- **视图遮盖**：`swe-agent`（保留最后 5 条工具输出，复现 SWE-agent 的 `LastNObservations`，并非 `mini-swe-agent`）、`swe-agent-bounded`（每轮加 `0.9 * window` 上界）。
- **组合与脚本**：`plan-execute`（开局规划 + 遮盖 + `piCompact` + 报错反思）、`pi-codemode` / `swe-agent-codemode`（QuickJS 脚本批量调用工具）。

## 组合遮盖与压缩的显式 `Program`

需要自定义组合时，直接编写显式 `Program`：用 `session.view` 投影单轮只读 `context`，用 `session.remember` 与 `session.recover` 在非结束轮次和溢出时改写 `history`（两者均接受单个 `Rewrite` 或按序执行的 `Rewrite[]`）：

```ts title="hybrid-style.ts"
import {
  codexCompact, maskObservations, reflectOnErrors, start, toolCalls, type Program,
} from "./src/dsl";

const mask = maskObservations({ keepLast: 6 });
const afterTurn = [
  codexCompact({ threshold: 0.85, maxTokens: 4_000 }),
  reflectOnErrors(3),
];

const main: Program = async (task, run) => {
  const session = start(task, run, { window: 65_536, view: mask, remember: afterTurn });
  let history = [session.task];

  for (let turn = 1; ; turn++) {
    const context = await session.view(history, turn);
    const reply = await session.query(context);
    if (session.isOverflow(reply)) {
      const smaller = await session.recover(history, turn);
      if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
      history = smaller;
      continue;
    }

    const results = await session.execute(reply, context, turn);
    history = [...history, reply, ...results];
    if (toolCalls(reply).length === 0) {
      return { messages: history, turns: turn, reason: "completed" };
    }
    history = await session.remember(history, turn);
  }
};

export default main;
```

- **投影 vs 赋值**：`context` 仅用于当轮 `query` 与 `execute`，不改 `history`；`history` 只在工具执行后追加、`recover` 缩容后替换、`remember` 后替换。
- **轮次与停止**：`query` 不提交轮次；`execute` 发出 1 条轮次记录（含纯文本回复）并重置连续溢出计数（最多连续重试 `2` 次）。`toolCalls(reply).length === 0` 仅表示模型停止请求工具，不等同于验证成功。
- **开局规划**：如需像 `plan-execute` 那样先规划，在循环前调用 `const plan = await session.ask(history, prompt)`（无工具调用），再在 `context` 前置 `handoffMessage("plan", ...)`。

## 覆盖语义与可选快捷写法

- **`start` 覆盖**：命令行 `--window`（`run.window`）与 `--tools`（`run.tools`）优先于 `start(task, run, options)` 的同名选项。
- **`remember` / `recover` 覆盖**：两者都会自动套用命令行 `--bounded`（`run.remember`），未传改写时默认为恒等函数，因此即使 `none` 开启 `--bounded` 也能在溢出时通过 `recover` 缩容。
- **可选快捷写法**：若只需标准单循环，可用 `agent({ window: 65_536, view: mask, remember: afterTurn })` 替代上面的循环；需要自定义分支或状态时请写显式 `Program`。

运行自定义文件（独立目录的 `program(dsl)` 工厂写法见[快速开始](../quickstart)）：

```bash
dslh --program hybrid-style.ts --window 65536 --model anthropic/claude-sonnet-4-5 --instruction task.md --cwd ./repo
```
