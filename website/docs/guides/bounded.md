---
id: bounded
slug: /guides/bounded
title: 用 bounded() 限制上下文
description: 为任意 compaction step 加上确定性的压缩后 token 上界。
---

在 `Program` 循环外定义 `const rewrite = bounded(piCompact(), { limit: 0.75 })`，在未结束的轮次末执行 `history = await session.remember(history, turn, rewrite)`，溢出时调用 `session.recover(history, turn, rewrite)`。`0.75` 仅限制压缩后输出上限，不改变 `piCompact()` 触发条件。

基于模型的 compaction 有可能压缩失败、在小窗口下重读过多大文件，或生成过长的摘要。用 `bounded()` 包裹任意 `Rewrite`，即可为压缩结果强制加上确定性的 token 上界：

```ts title="bounded-claude.ts"
import { agent, bounded, claudeCodeCompact } from "./src/dsl";

export default agent({
  remember: bounded(claudeCodeCompact({ maxFiles: 5 }), { limit: 0.6 }),
});
```

无需改动代码，也可以在命令行用 `--bounded` 直接包裹任意内置 style 的 `remember` 阶段：

```bash
dslh --style claude-code --bounded 0.6 --window 65536 --instruction task.md --cwd ./repo
```

## 按窗口比例或 Token 数指定 `limit`

`limit` 支持两种写法：

- **窗口比例（`limit <= 1`）**：乘以 `ctx.window`。例如在 `--window 65536` 下，`{ limit: 0.6 }` 将压缩后上下文限制在 `39_321.6` token 以内。
- **明确 token 数（`limit > 1`）**：直接作为 token 上限，例如 `{ limit: 40_000 }`。

`bounded()` 使用 `messageTokens(out) + overhead(input)` 度量体积，其中 `overhead` 是最近一次服务端回复用量相比纯消息估算多出的开销（涵盖 system prompt、工具声明与分词器差异），与下一轮 `tokens()` 将读到的数值保持一致。

## `bounded()` 何时介入兜底

在内层 `r` 未触发压缩的普通轮次，`bounded(r, { limit })` 不会主动压缩。只有当输出体积超过 `limit`，**并且**发生以下任一情况时，它才会启动兜底函数 `fallback`：

- `r` 内部的某个 `defineCompaction` 已触发（包括触发后报错或未找到切分点的情况）。
- `r` 抛出了非致命错误（`OutOfFuel` 与中断信号除外，这两者会直接向上抛出）。
- 当轮处于真实窗口溢出恢复路径（`ctx.overflow === true`）。
- `r` 不含任何 `defineCompaction`，且直接修改并返回了新的消息列表。

因此，在 `remember` 中串联非压缩类 step（如 `plan-execute` 中的 `reflectOnErrors`）不会在普通轮次误触兜底截断。如果要在每轮 `view` 投影上都强制检查窗口上限（即使内层条数触发器尚未达到阈值），可以像内置的 [`swe-agent-bounded`](../styles#swe-agent-bounded) 那样设置 `if (ctx.attempt) ctx.attempt.fired = true`。

## 默认兜底函数 `keepNewest` 的工作方式

一旦 `r` 的输出超过 `limit`，`bounded()` 会丢弃 `r` 超限的输出，改为在 `r` 的**原始输入消息**上运行确定性的 `keepNewest`：

1. 固定保留本轮运行的初始用户任务（`ctx.task` 或首条 `user` 消息），后跟一行提示标记 `[Earlier messages were dropped to keep the context within its bound.]`。
2. 从原始输入末尾向前挑选能放进 `limit - overhead` 预算的最长完整后缀（起点不能是 `toolResult`，确保工具调用与结果成对保留）。
3. 如果连最新一轮单轮消息都放不下（例如单次 `bash` 打出了 200 KB 日志），它会保留该最新轮次，并用二分查找为该轮所有 `toolResult` 计算出能塞进预算的最大均等字符截断长度。保留截断后的最新轮输出可以防止模型丢失刚刚执行过的命令记忆而反复重跑同一条命令。

关于 `size(bounded(r)(msgs)) <= limit` 对任意 `r` 成立的严格前提与边界说明，见[理论边界与契约](../theory#compaction-契约与-bounded)。

## 自定义 `Fallback` 函数

传入 `fallback` 可以替换默认的裁剪策略。传给 `fallback` 的第三个参数 `budget` 已经提前扣除了 `overhead(input)`（即 `limit - overhead`）：

```ts title="custom-fallback.ts"
import {
  agent, bounded, codexCompact, handoffMessage, tokens, type Fallback,
} from "./src/dsl";

const taskOnlyFallback: Fallback = (pinned, _rest, budget) => {
  const note = handoffMessage(
    "my-fallback-note",
    "[Context reset to the original task after oversized compaction.]",
    pinned,
  );
  const candidate = [...pinned, note];
  return tokens(candidate) <= budget ? candidate : pinned;
};

export default agent({
  remember: bounded(codexCompact(), {
    limit: 0.65,
    name: "codex-bounded",
    fallback: taskOnlyFallback,
  }),
});
```

## 查看 `bounded-fallback` 日志事件

每当兜底函数替换了 `r` 的结果，`bounded()` 都会向 `events.jsonl` 写入一条 `bounded-fallback` 事件，并同步更新 `summary.json`：

```json title="events.jsonl（节选）"
{"t":41200,"event":"bounded-fallback","name":"bounded","phase":"remember","turn":14,"before":46810,"after":34920,"overhead":2150,"limit":39321.6,"window":65536,"exceeded":false}
```

- `contracts.boundedFallbacks`：`remember` 阶段触发兜底替换的次数。
- `contracts.boundedExceeded`（对应事件中 `exceeded: true`）：连 `[...pinned, note]` 本身（或自定义 `fallback` 的返回值）都超过 `limit` 的次数。
- `contracts.postFractions`：将该轮压缩后的窗口占比更新为 `bounded()` 兜底后的 `after / window`。
