---
id: write-compaction
slug: /guides/write-compaction
title: 编写自定义 Compaction
description: 使用 defineCompaction、token 触发器、模型摘要辅助函数与运行时契约编写自己的 compaction step。
---

在 `Program` 循环外定义 `const rewrite = rollingSummary()`，在未结束的轮次末执行 `history = await session.remember(history, turn, rewrite)`，溢出时调用 `session.recover(history, turn, rewrite)`。它与其他 `Rewrite` 用法相同，也可按需用 `bounded` 包装。

使用 `defineCompaction` 可以把任意消息改写函数包装为具名 compaction step，自动获得条件触发、窗口溢出兜底触发、结构化事件日志以及运行时契约检查：

```ts title="rolling-summary.ts"
import {
  agent, askInContext, defineCompaction, handoffMessage, pastWindow, splitByTokens,
} from "./src/dsl";

export const rollingSummary = ({ threshold = 0.8, keepTokens = 16_000 } = {}) =>
  defineCompaction({
    name: "rolling-summary",
    ...pastWindow(threshold),
    async rewrite(msgs, ctx) {
      const [older, recent] = splitByTokens(msgs, keepTokens);
      if (older.length === 0) return msgs;
      const summary = await askInContext(
        older,
        "Summarize completed work, modified files, and remaining steps.",
        ctx,
        { maxTokens: 2_000 },
      );
      return [handoffMessage("rolling-summary", summary, msgs), ...recent];
    },
  });

export default agent({ remember: rollingSummary() });
```

## 从最简单的 `Rewrite` 开始

在底层，所有 compaction 都是符合 `Rewrite` 签名的普通函数：

```ts
type Rewrite = (msgs: Messages, ctx: Ctx) => Messages | Promise<Messages>;
```

下面是一个不调用模型的最小 compaction：当消息总数超过 30 条时，固定保留第 1 条用户任务消息以及最近约 `12_000` token 的对话：

```ts title="drop-oldest.ts"
import { agent, handoffMessage, splitByTokens, type Rewrite } from "./src/dsl";

const dropOldest: Rewrite = (msgs) => {
  if (msgs.length <= 30) return msgs;
  const [task, ...rest] = msgs;
  const [dropped, kept] = splitByTokens(rest, 12_000);
  if (dropped.length === 0) return msgs;
  return [
    ...(task ? [task] : []),
    handoffMessage("drop-note", "[Older turns dropped.]", msgs),
    ...kept,
  ];
};

export default agent({ remember: dropOldest });
```

切分消息列表时请始终使用 `splitByTokens` 或 `cutPoint`，不要直接按固定下标 `slice`。在任意位置硬切可能把 `toolResult` 与发出该调用的 `assistant` 消息拆开，导致模型接口报错。

## 用 `defineCompaction` 添加触发器

把改写函数交给 `defineCompaction` 后，它会自动处理三件事：

1. 当 `when(msgs, ctx)` 返回 `true` 时，**或者**当 `loop()` 在真实窗口溢出后进入 `remember` 恢复阶段（`ctx.overflow === true`）时，调用 `rewrite`。
2. 只要 `rewrite` 返回了新的消息数组，就向事件流发出一条记录压缩前后 token 数的 `compaction` 事件。
3. 若 `rewrite` 抛出普通运行时异常（例如摘要请求失败），它会在 `compaction` 事件中记录 `error` 并原样返回 `msgs` 让任务继续（`OutOfFuel` 与 `AbortSignal` 中断仍会正常向上抛出）。

对于按窗口比例触发的 compaction，直接展开 `pastWindow(fraction)` 即可同时设置 `when`（`tokens(msgs) > fraction * ctx.window`）与 `trigger`（`fraction * ctx.window`）：

```ts
import { defineCompaction, pastWindow } from "./src/dsl";

const myCompact = defineCompaction({
  name: "my-compact",
  ...pastWindow(0.75), // 超过 ctx.window 的 75% 时触发
  rewrite(msgs, ctx) {
    // ...
    return msgs;
  },
});
```

对于按条数触发的规则（例如工具输出超过 `N` 条时遮盖），只需提供 `when` 并省略 `trigger`：

```ts
import { defineCompaction } from "./src/dsl";

export const afterTwentyMessages = defineCompaction({
  name: "msg-cap",
  when: (msgs) => msgs.length > 20,
  rewrite(msgs) {
    return msgs;
  },
});
```

## 调用模型生成历史摘要

`src/lib/compaction.ts` 提供两个经过 `ctx.io.llm` 的摘要辅助函数（摘要调用同样计入 fuel、遵循 `--thinking` 配置，并被录制到回放日志中）：

- **`askInContext(msgs, prompt, ctx, { system?, maxTokens? })`**：在原对话 `msgs` 末尾追加 `prompt`，保留工具声明并将 `toolChoice` 设为 `"none"`，从而直接复用服务商的提示词缓存前缀。如果当前已处于溢出状态（`ctx.overflow`）、该次请求发生溢出或模型未返回文本，它会自动回退到 `summarize`。
- **`summarize(msgs, instructions, ctx, { maxTokens? })`**：把 `msgs` 序列化为 `<conversation>...</conversation>` 纯文本，以独立的摘要 system prompt 发起无工具请求（`cacheRetention: "none"`）。

传入 `maxTokens` 可限制可见摘要文本的 token 上界（按每 token 3.5 字符估算）。当开启推理档位（`--thinking` 不为 `off`）时，辅助函数会自动向服务端申请 `maxTokens + 32_768` 的输出预算，防止推理思考耗尽预算导致正文为空，最后再对可见正文执行截断。

生成摘要后，使用 `handoffMessage(kind, text, msgs)` 将其插入新消息列表：

```ts
import { handoffMessage, splitByTokens, summarize, type Rewrite } from "./src/dsl";

export const outOfBandSummary: Rewrite = async (msgs, ctx) => {
  const [older, recent] = splitByTokens(msgs, 12_000);
  if (older.length === 0) return msgs;
  const summary = await summarize(older, "List key findings and edited files.", ctx, {
    maxTokens: 1_500,
  });
  return [handoffMessage("my-summary", summary, msgs), ...recent];
};
```

`handoffMessage` 使用 `stampAfter(msgs)` 生成确定性的递增逻辑时间戳，避免旧回复的用量锚点干扰后续 token 估算，同时保证离线回放时触发时机完全一致。

## 在日志中检查 Compaction 契约

每次 `defineCompaction` 触发执行后，都会自动检查两条运行时契约；若违反则发出 `compaction-violation` 事件：

- **`no-shrink`**：`messageTokens(after) >= messageTokens(before)`。即 compaction 执行失败、未找到切分点或改写后消息体积反而没有变小。
- **`thrash`**：`messageTokens(after) + overhead(before) >= trigger - margin * ctx.window`（默认 `margin = THRASH_MARGIN = 0.05`，仅对定义了 `trigger` 的 step 检查）。说明压缩后的上下文依然紧贴触发线，下一轮极可能再次触发抖动压缩。

契约检查仅做观测记录，不会拦截或篡改 `rewrite` 的返回值。开启 `--log runs/test` 运行后，可在 `events.jsonl` 与 `summary.json` 中查看压缩记录：

```json title="events.jsonl（节选）"
{"t":18420,"event":"compaction","type":"compaction","name":"rolling-summary","phase":"remember","turn":9,"before":54120,"after":18450,"next":20310,"window":65536,"msgsBefore":28,"msgsAfter":9}
```

如果你的 compaction 可能产生超出预期的体积（例如重读大文件或未限制摘要长度），可以用 [`bounded()`](./bounded) 在外层套上确定性的体积上界。
