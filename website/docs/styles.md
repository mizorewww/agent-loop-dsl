---
id: styles
slug: /styles
title: 内置 Style
description: 九种内置编程 agent style 的对比总表与逐项源码说明。
---

`agent-loop-dsl` 在 `src/styles/`（由 `src/dsl.ts` 导出为 `styles`）中内置了九种 harness style。所有 style 共享同一份 `CODING_AGENT` system prompt 和四个编程工具（`bash`、`read`、`edit`、`write`），区别仅在于各自的 loop 角色、compaction step 或工具暴露模式。

| Style | 阶段与工具模式 | 触发条件 | 保留内容 | 每次 Compaction 的模型调用数 |
| :--- | :--- | :--- | :--- | :--- |
| [`pi`](#pi) | `remember`, `direct` | `tokens > window - min(16384, window / 4)` | 增量更新的 `compactionSummary` + 读写文件清单 + 最新约 `min(20000, (window - reserve) / 2)` token 消息 | 1 次（跨轮切分时 2 次） |
| [`codex`](#codex) | `remember`, `direct` | `tokens > 0.9 * window` | 真实 `user` 消息（`<= 20000` token）+ 带交接前缀的摘要 | 1 次 |
| [`claude-code`](#claude-code) | `remember`, `direct` | `tokens > window - min(33000, window / 4)` | 9 节结构化 `<summary>` + 最近接触的最多 5 个文件的磁盘最新内容（每个 `<= 20000` 字符） | 1 次（另加最多 5 次 `io.readFile`） |
| [`swe-agent`](#swe-agent) | `view`, `direct` | `toolResult` 条数 `> 5` | 内存完整历史不变；`view` 将除最后 5 条外的旧工具输出替换为单行占位符 | 0 次 |
| [`swe-agent-bounded`](#swe-agent-bounded) | `view`, `direct` | 每轮 `view` 检查；超过 `0.9 * window` 触发兜底 | 内存完整历史不变；遮盖后的 `view` 经 `bounded()` 严格限制在 `0.9 * window` 以内 | 0 次 |
| [`gemini-cli`](#gemini-cli) | `remember`, `direct` | `tokens > 0.5 * window` | 最早 70% 历史经两轮自检生成的 `<state_snapshot>` XML + 最新 30% 原文消息 | 2 次（溢出回退时 1 次） |
| [`plan-execute`](#plan-execute) | `init` + `view` + `remember`, `direct` | 第 0 轮规划；输出 `> 8` 条遮盖；`pi` 触发线；连续 `>= 3` 次工具报错 | `view` 置顶初始计划并保留最后 8 条输出；`remember` 执行 `piCompact` 与连续报错反思提示 | `init` 1 次；压缩同 `pi` |
| [`pi-codemode`](#pi-codemode) | `remember`, `codemode` (`only`) | 同 `pi` | 压缩逻辑同 `pi`；模型仅通过 QuickJS 脚本调用工具 | 1 次（跨轮切分时 2 次） |
| [`swe-agent-codemode`](#swe-agent-codemode) | `view`, `codemode` (`only`) | 脚本 `toolResult` 条数 `> 5` | 遮盖逻辑同 `swe-agent`；模型仅通过 QuickJS 脚本调用工具 | 0 次 |

## `pi`

```ts title="src/styles/pi.ts"
import { agent, piCompact } from "./src/dsl";

export default agent({ remember: piCompact() });
```

- **触发条件**：调用 `shouldCompact(tokens(msgs), ctx.window, settings)`，当 `tokens(msgs) > window - reserve` 时触发；`reserve` 默认为 `min(16_384, window / 4)`。
- **保留内容**：通过 `findCutPoint` 在不拆散工具调用与结果的前提下保留最新约 `keepRecent` token（默认 `min(20_000, (window - reserve) / 2)`）；将更早的消息归纳为 `compactionSummary`，增量融合上一轮摘要，对横跨切分点的单轮前缀单独摘要，并持续累加 `<read-files>` 与 `<modified-files>` 文件清单。
- **可选参数**：`piCompact({ reserve?: number, keepRecent?: number })`。
- **对标实现**：直接复用 `@earendil-works/pi-coding-agent` 原生的 `shouldCompact`、`findCutPoint` 与 `compact()`（通过 `summarizerStream(ctx)` 接入 `io.llm`）。

## `codex`

```ts title="src/styles/codex.ts"
import { agent, codexCompact } from "./src/dsl";

export default agent({ remember: codexCompact({ threshold: 0.9 }) });
```

- **触发条件**：`tokens(msgs) > threshold * ctx.window`（默认 `0.9 * window`）。
- **保留内容**：筛选出 `role === "user"` 的真实用户消息（经 `keepLastTokens` 最多保留最新 `userBudget = 20_000` token），用 `askInContext` 在原对话上下文中请求交接摘要，并将全部助手与工具历史替换为 `[...realUserMessages, handoffMessage("codex-summary", ...)]`。
- **可选参数**：`codexCompact({ threshold?: number, userBudget?: number, maxTokens?: number })`。
- **对标实现**：遵循 `openai/codex`（`codex-rs/core/templates/compact/*.md`）的检查点摘要提示词与交接引导语。

## `claude-code`

```ts title="src/styles/claude-code.ts"
import { agent, claudeCodeCompact } from "./src/dsl";

export default agent({ remember: claudeCodeCompact({ maxFiles: 5 }) });
```

- **触发条件**：`tokens(msgs) > window - Math.min(33_000, window / 4)`。
- **保留内容**：先在上下文中请求模型输出 `<analysis>` 草稿（随后丢弃）与包含 9 个固定章节的 `<summary>`（用户意图、关键技术概念、文件与代码片段、报错与修复、问题排查过程、全部用户消息、待办事项、当前工作、下一步建议）；随后对最近读写过的最多 `maxFiles` 个文件调用 `ctx.io.readFile(path)`，把每个文件最多前 `fileChars` 个字符的磁盘当前内容作为 `claude-code-file` 消息附在摘要之后。
- **可选参数**：`claudeCodeCompact({ maxFiles?: number, fileChars?: number, maxTokens?: number })`（默认 `maxFiles = 5`、`fileChars = 20_000`）。
- **对标实现**：浓缩自 Claude Code 的公开 `/compact` 提示词及压缩后活跃文件重读机制。

## `swe-agent`

```ts title="src/styles/swe-agent.ts"
import { agent, maskObservations } from "./src/dsl";

export default agent({ view: maskObservations({ keepLast: 5 }) });
```

- **触发条件**：`toolResult` 消息数量超过 `keepFirst + keepLast`（默认 `5`）。位于 `view` 阶段，底层历史从不删除。
- **保留内容**：所有用户消息、所有模型的思考与工具调用参数、最前 `keepFirst`（`0`）条和最后 `keepLast`（`5`）条工具输出全文；其余旧 `toolResult` 在当轮 `view` 中被替换为 `Old environment output: (N lines omitted)`。
- **可选参数**：`maskObservations({ keepLast?: number, keepFirst?: number })`。
- **对标实现**：复现 SWE-agent 的 `LastNObservations`（`last_n_observations`）历史处理器。

## `swe-agent-bounded`

```ts title="src/styles/swe-agent-bounded.ts"
import { agent, bounded, maskObservations, type Rewrite } from "./src/dsl";

const mask = maskObservations({ keepLast: 5 });

const maskEveryTurn: Rewrite = (msgs, ctx) => {
  if (ctx.attempt) ctx.attempt.fired = true;
  return mask(msgs, ctx);
};

export default agent({ view: bounded(maskEveryTurn, { limit: 0.9 }) });
```

- **触发条件**：除遮盖早于最后 5 条的工具输出外，每轮 `view` 都标记 `ctx.attempt.fired = true`，使 `bounded()` 在工具输出不足 5 条但单条体积巨大时依然检查 `0.9 * window` 上限。
- **保留内容**：底层完整历史原封不动；当遮盖视图不超过 `0.9 * window` 时与 `swe-agent` 完全一致，超出时由 `keepNewest` 在当轮 `view` 投影上裁剪（必要时二分截断单轮超大输出）。
- **对标实现**：针对 [`swe-agent`](#swe-agent) 在 64K 窗口下仅凭 5 条大输出就涨到 `107K` token 而设计的有界投影变体。

## `gemini-cli`

```ts title="src/styles/gemini-cli.ts"
import { agent, geminiCompact } from "./src/dsl";

export default agent({ remember: geminiCompact({ threshold: 0.5, preserve: 0.3 }) });
```

- **触发条件**：`tokens(msgs) > threshold * ctx.window`（默认 `0.5 * window`）。
- **保留内容**：在合法切分点保留最新 `preserve`（`30%`）估算 token 的原始消息，将其余最早 `70%` 压缩进 `<state_snapshot>` XML（含 `<overall_goal>`、`<active_constraints>`、`<key_knowledge>`、`<artifact_trail>`、`<file_system_state>`、`<recent_actions>`、`<task_state>`）。摘要分两轮在上下文内完成：第 1 轮起草快照，第 2 轮自检核对遗漏并输出修订版（若遇窗口溢出则回退为单轮独立 `summarize`）。
- **可选参数**：`geminiCompact({ threshold?: number, preserve?: number, maxTokens?: number })`。
- **对标实现**：浓缩自 `gemini-cli` 的聊天历史压缩服务及其两轮自检流程。

## `plan-execute`

```ts title="src/styles/plan-execute.ts"
import {
  agent, maskObservations, piCompact, plan, reflectOnErrors, showPlan,
} from "./src/dsl";

export default agent(() => {
  let current = "";
  return {
    init: plan((p) => (current = p)),
    view: [maskObservations({ keepLast: 8 }), showPlan(() => current)],
    remember: [piCompact(), reflectOnErrors(3)],
  };
});
```

- **触发条件**：`init` 在第 1 轮前执行一次；`view` 在工具输出超过 8 条时遮盖旧输出并在每轮置顶计划；`remember` 按 `piCompact` 阈值压缩，并在末尾连续 3 条 `toolResult` 报错（`isError: true`）时追加反思提示。
- **保留内容**：置顶初始计划 + 最近 8 条工具输出视图、`piCompact` 增量摘要，以及连续报错恢复提示。
- **对标实现**：由内置 step 组合而成的先规划后执行（Plan-and-Solve）与报错反思（Reflexion）复合基线。

## `pi-codemode`

```ts title="src/styles/pi-codemode.ts"
import { agent, codemode, piCompact } from "./src/dsl";

export default agent({ tools: codemode({ mode: "only" }), remember: piCompact() });
```

- **触发条件**：同 [`pi`](#pi)（`tokens(msgs) > window - min(16_384, window / 4)`）。
- **保留内容**：增量更新的 `compactionSummary` + 读写文件清单 + 最新约 `keepRecent` token 消息；同时将 `tools` 设为 `codemode({ mode: "only" })`，所有 `bash`、`read`、`edit`、`write` 调用均在 QuickJS 脚本中完成。
- **对标实现**：结合 `pi` 原生压缩与 `@earendil-works/pi-codemode`。详见[使用 Code Mode](./codemode)。

## `swe-agent-codemode`

```ts title="src/styles/swe-agent-codemode.ts"
import { agent, codemode, maskObservations } from "./src/dsl";

export default agent({ tools: codemode({ mode: "only" }), view: maskObservations({ keepLast: 5 }) });
```

- **触发条件**：`codemode` 脚本 `toolResult` 条数超过 `5`（位于 `view` 阶段）。
- **保留内容**：内存完整历史不变；`view` 保留最后 5 条脚本输出并将更早的脚本输出遮盖为单行占位说明，工具暴露模式为 `codemode({ mode: "only" })`。
- **对标实现**：结合 SWE-agent 的 `LastNObservations` 遮盖与 `@earendil-works/pi-codemode`。详见[使用 Code Mode](./codemode)。

## 无模型基线 Step：`truncate`

除了上述九个内置 `--style` 名称外，`src/dsl.ts` 还导出了零模型调用的截断基线 `truncate()`，方便在自定义 style 和消融实验中使用：

```ts title="truncate-style.ts"
import { agent, truncate } from "./src/dsl";

export default agent({ remember: truncate({ threshold: 0.8, target: 0.5 }) });
```

当上下文超过 `threshold * window`（默认 `0.8`）时，`truncate` 保留首条 `user` 任务消息，插入一行 `[Earlier messages were dropped to save context.]`，并在合法的 `splitByTokens` 边界处保留最新约 `target * window`（默认 `0.5`）token 的对话。
