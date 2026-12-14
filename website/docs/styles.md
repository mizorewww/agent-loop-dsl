---
id: styles
slug: /styles
title: 内置 Style
description: 十一种内置编程 agent style 的对比总表、配方差异与精确阈值参考。
---

`src/styles/` 下的 11 种内置 style 共享基础提示词 `CODING_AGENT`。默认向模型提供 `bash`、`read`、`edit`、`write`。Code Mode 会追加说明，并改变模型能直接调用的工具。模型不再请求工具时，循环以 `"completed"` 结束。要验证任务是否完成，还需要单独检查。

下表可以按实验变量查找策略。各节展示实际代码，省略导入。参见[选择与组合 Style](./guides/choose-and-combine-styles)。

| Style | 作用位置与工具 | 触发条件 | 保留内容 | 压缩模型调用 |
| :--- | :--- | :--- | :--- | :--- |
| [`none`](#none) | 无（溢出走 `recover`），`direct` | 无（`--bounded` 溢出时触发） | 完整原始历史 | 0 |
| [`truncate`](#truncate) | `remember`，`direct` | `tokens > 0.8 * window` | 首条 `user` 任务 + 提示 + 最新 `~0.5 * window` token | 0 |
| [`pi`](#pi) | `remember`，`direct` | `tokens > window - min(16384, window / 4)` | 增量 `compactionSummary` + 文件清单 + 最新 `~min(20000, (window - reserve) / 2)` token | 1（跨轮 2） |
| [`codex`](#codex) | `remember`，`direct` | `tokens > 0.9 * window` | 真实 `user` 消息（`<= 20000` token）+ 交接摘要 | 1 |
| [`claude-code`](#claude-code) | `remember`，`direct` | `tokens > window - min(33000, window / 4)` | 9 节 `<summary>` + 最多 5 个近期文件磁盘原文（各 `<= 20000` 字符） | 1（+ `<= 5` 读文件） |
| [`swe-agent`](#swe-agent) | `view`，`direct` | `toolResult > 5` | 完整 `history` 不变；`view` 遮盖除最后 5 条外的工具输出 | 0 |
| [`swe-agent-bounded`](#swe-agent-bounded) | `view`，`direct` | 每轮 `view`；超 `0.9 * window` 兜底 | 完整 `history` 不变；`bounded()` 检查遮盖后的视图 | 0 |
| [`gemini-cli`](#gemini-cli) | `remember`，`direct` | `tokens > 0.5 * window` | 最早 70% 两轮自检 `<state_snapshot>` XML + 最新 30% 原文 | 2（溢出 1） |
| [`plan-execute`](#plan-execute) | `ask` + `view` + `remember`，`direct` | 开局规划；输出 `> 8` 遮盖；`pi` 线；连续 `>= 3` 报错 | `view` 置顶计划并留后 8 条输出；`remember` 走 `piCompact` + 反思提示 | 规划 1；压缩同 `pi` |
| [`pi-codemode`](#pi-codemode) | `remember`，`codemode` (`only`) | 同 `pi` | 压缩同 `pi`；仅通过 QuickJS 脚本调工具 | 1（跨轮 2） |
| [`swe-agent-codemode`](#swe-agent-codemode) | `view`，`codemode` (`only`) | 脚本 `toolResult > 5` | 遮盖同 `swe-agent`；仅通过 QuickJS 脚本调工具 | 0 |

## `none`

```ts
export default agent({});
```

模型每轮看到全部历史。比较输入峰值和任务成本时，可用它作为基线。

## `truncate`

```ts
export default agent({
  remember: truncate({ threshold: 0.8, target: 0.5 }),
});
```

- **行为与参数**：`truncate({ threshold?, target? })`。超过 `threshold * window`（默认 `0.8`）时保留首条 `user` 任务、插入 `[Earlier messages were dropped to save context.]`，并在 `splitByTokens` 合法边界保留最新约 `target * window`（默认 `0.5`）token。

## `pi`

```ts
export default agent({
  remember: piCompact(),
});
```

- **行为与参数**：`piCompact({ reserve?, keepRecent? })`。用 `remainingTokensBelow` 表达 Pi 的预留规则，切分与摘要使用 Pi 的 `findCutPoint` 和 `compact()`。超过 `window - reserve`（`reserve` 默认 `min(16_384, window / 4)`）时保留最新约 `keepRecent`（默认 `min(20_000, (window - reserve) / 2)`）token，将更早历史增量合并进 `compactionSummary`，单轮跨切分点时单独摘要前缀，并累计 `<read-files>` 与 `<modified-files>`。

## `codex`

```ts
export default agent({
  remember: codexCompact({ threshold: 0.9 }),
});
```

- **行为与参数**：`codexCompact({ threshold?, userBudget?, maxTokens? })`。遵循 `openai/codex` 检查点提示词：超过 `0.9 * window` 时经 `keepLastTokens` 保留最多 `userBudget = 20_000` token 的真实 `role === "user"` 消息，用 `askInContext` 生成交接摘要并替换为 `[...realUserMessages, handoffMessage("codex-summary", ...)]`。

## `claude-code`

```ts
export default agent({
  remember: claudeCodeCompact({ maxFiles: 5 }),
});
```

- **行为与参数**：`claudeCodeCompact({ maxFiles?, fileChars?, maxTokens? })`。超过 `window - Math.min(33_000, window / 4)` 时在上下文中生成 `<analysis>`（丢弃）与 9 节 `<summary>`（意图、技术概念、文件与代码、报错与修复、排查过程、用户消息、待办、当前工作、下一步），再对最近接触的最多 `maxFiles`（默认 `5`）个文件调用 `ctx.io.readFile`，各附前 `fileChars`（默认 `20_000`）字符作为 `claude-code-file` 消息。

## `swe-agent`

```ts
export default agent({
  view: maskObservations({ keepLast: 5 }),
});
```

- **行为与参数**：`maskObservations({ keepLast?, keepFirst? })`。`toolResult` 超过 `keepFirst + keepLast`（默认 `0 + 5`）时，在 `context` 中将旧输出替换为 `Old environment output: (N lines omitted)`，`history` 完整不变。
- **与 `mini-swe-agent` 的区别**：本 DSL 的命令式循环风格受 `mini-swe-agent` 启发，但 `swe-agent` style 复现的是完整 SWE-agent 的 `LastNObservations` 历史处理器（沿用共享提示词与四个工具），并非 `mini-swe-agent` 仅带 `bash` 且无遮盖循环的复刻。

## `swe-agent-bounded`

```ts
const mask = maskObservations({ keepLast: 5 });

export default agent({
  view: bounded(mask, { limit: 0.9, check: "always" }),
});
```

- **行为**：每轮检查遮盖后的视图。若超过 `0.9 * window`，`keepNewest` 会从原始历史重建视图，保留任务和最近几轮。若仅任务、提示和额外开销就已超限，事件会标记 `exceeded: true`。完整历史不变。

## `gemini-cli`

```ts
export default agent({
  remember: geminiCompact({ threshold: 0.5, preserve: 0.3 }),
});
```

- **行为与参数**：`geminiCompact({ threshold?, preserve?, maxTokens? })`。超过 `0.5 * window` 时在合法切分点保留最新 `preserve`（`30%`）估算 token，将最早 `70%` 经两轮上下文内自检压缩为 `<state_snapshot>` XML（含 `<overall_goal>`、`<active_constraints>`、`<key_knowledge>`、`<artifact_trail>`、`<file_system_state>`、`<recent_actions>`、`<task_state>`；溢出时回退单轮独立 `summarize`）。

## `plan-execute`

```ts
const planExecute: Program = async (task, run) => {
  const session = start(task, run);
  const plan = await session.ask([session.task], PLAN_PROMPT);

  const execute = agent({
    view: [maskObservations({ keepLast: 8 }), showPlan(plan)],
    remember: [piCompact(), reflectOnErrors(3)],
  });

  return execute(task, run);
};

export default planExecute;
```

- **行为**：结合开局规划（无工具调用）、留后 8 条工具输出的 `view` 遮盖、`piCompact` 增量压缩，以及末尾连续 3 条 `isError: true` 工具结果后的反思提示。

## `pi-codemode`

```ts
export default agent({
  tools: codemode({ mode: "only" }),
  remember: piCompact(),
});
```

- **行为**：压缩触发与保留逻辑同 [`pi`](#pi)，全部工具调用在 QuickJS 沙箱脚本中完成；命令行 `--tools` 可覆盖 `options.tools`。详见[使用 Code Mode](./codemode)。

## `swe-agent-codemode`

```ts
export default agent({
  tools: codemode({ mode: "only" }),
  view: maskObservations({ keepLast: 5 }),
});
```

- **行为**：遮盖逻辑同 [`swe-agent`](#swe-agent)（按脚本 `toolResult` 计数超过 `5` 条触发），仅暴露 `codemode` 工具。详见[使用 Code Mode](./codemode)。
