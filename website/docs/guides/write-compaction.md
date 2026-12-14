---
id: write-compaction
slug: /guides/write-compaction
title: 编写自定义 Compaction
description: 用 compaction 编写滚动摘要，选择何时压缩、保留哪些消息，并检查溢出恢复和压缩日志。
---

写一个压缩策略，先回答两个问题。**什么时候压缩**由 `when` 决定，**压缩后留下哪些消息**由 `rewrite` 的返回值决定。

下面的[滚动摘要示例](https://github.com/mizorewww/agent-loop-dsl/blob/main/examples/rolling-summary.ts)在用量超过窗口的 80% 时，保留原始任务和最近约 16,000 tokens 的工作记录，把中间的对话替换成摘要。将下面的代码保存到仓库根目录即可使用。

```ts title="rolling-summary.ts"
import { agent, compaction, splitByTokens, windowUsed } from "./src/dsl";

const PROMPT = "Update the previous summary. Keep user constraints, decisions, changed files, failing tests and next steps.";

export const rollingSummary = compaction({
  name: "rolling-summary",
  when: windowUsed(0.8),

  async rewrite(history, { summarize }) {
    const [task, ...work] = history;
    const [older, recent] = splitByTokens(work, 16_000);
    if (!task || !older.length) return history;

    const summary = await summarize([task, ...older], { prompt: PROMPT, maxTokens: 2_000 });
    return [task, summary, ...recent];
  },
});

export default agent({ remember: rollingSummary });
```

```text
压缩前   原始任务 │ 上次摘要和较早的工作记录 │ 近期工作记录
压缩后   原始任务 │ 更新后的摘要             │ 近期工作记录
```

这个循环始终把原始任务放在第一条。`splitByTokens` 按合法切分点保留近期消息，避免把工具调用与结果拆开。找不到可替换的旧消息时，直接返回原数组，省去一次模型请求。`summarize` 直接返回能放进历史的消息。它用完整的原历史生成确定的时间戳，让重放时的 token 估算不受旧回复用量的干扰。

## 把策略放进循环

上面的 `agent({ remember: rollingSummary })` 已经处理了正常轮次和溢出恢复。如果用 `start` 自己写循环，先写 `const session = start(task, run, { remember: rollingSummary })`。正常轮次和溢出恢复自动使用同一策略。

- **正常轮次** 在追加回复和工具结果、确认还要继续之后，执行 `history = await session.remember(history, turn)`。
- **模型报告溢出** 在执行工具之前进入下面的分支。`recover` 会绕过 `when` 尝试压缩。如果消息没有严格缩小，或已经连续重试两次，它会返回 `undefined`。

```ts
if (session.isOverflow(reply)) {
  const smaller = await session.recover(history, turn);
  if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
  history = smaller;
  continue;
}
```

如果只想改变某次请求，可以在 `query` 前用 `session.view(history, turn, policy)` 生成临时上下文，把它交给 `query` 和 `execute`，仍向原始 `history` 追加结果。参见 [SWE-agent 示例](https://github.com/mizorewww/agent-loop-dsl/blob/main/src/styles/swe-agent.ts)。

## 单独更换触发条件

保持 `rewrite` 的函数体不变，只改 `when`。用下面两个预留量条件时，从 `./src/dsl` 导入 `remainingTokensBelow`。

| 条件 | 触发时机 |
| --- | --- |
| `windowUsed(0.8)` | 估算用量严格超过窗口的 80% |
| `remainingTokensBelow(16_384)` | 剩余空间严格小于 16,384 tokens |
| `remainingTokensBelow(w => Math.min(16_384, w / 4))` | 根据窗口大小 `w` 计算预留量，适配较小窗口 |
| `(history) => history.length > 20` | 消息超过 20 条 |

在 262,144 tokens 的窗口下，固定预留 16,384 tokens 时，估算用量等于 245,760 还不会触发。下一次检查时若用量已达 245,761 就会触发。

`windowUsed` 和 `remainingTokensBelow` 都会给 `thrash` 检查提供阈值。普通函数默认只检查 `no-shrink`。显式传入 `trigger` 可以覆盖诊断阈值，触发时机仍由 `when` 决定。旧写法 `...pastWindow(0.8)` 继续可用。

## 模型摘要与可见长度上限

上例从 `rewrite` 的第二个参数取出 `summarize`。它默认在给定对话中请求摘要，也可以选择 `mode: "standalone"`。`note(text)` 可以直接插入说明，`await readFile(path, { maxChars: 2_000 })` 返回带文件路径的消息，文件无法读取时可能返回 `undefined`。

需要自行解析 XML、构造请求或使用自定义消息格式时，使用 `defineCompaction`。它传入完整 `Ctx`。以下两个独立函数返回字符串，模型调用均计入 fuel，支持录制和回放。

- **`askInContext(msgs, prompt, ctx, { system?, maxTokens? })`** 在原对话 `msgs` 末尾追加 `prompt`，保留工具声明并将 `toolChoice` 设为 `"none"`，以便尝试复用服务商的提示词缓存前缀。若当前已处于溢出状态（`ctx.overflow`）、该次请求溢出或模型未返回文本，它会自动回退到 `summarize`。
- **`summarize(msgs, instructions, ctx, { maxTokens? })`** 将 `msgs` 序列化为 `<conversation>...</conversation>` 纯文本，使用独立的摘要 system prompt 发起无工具请求，并将 `cacheRetention` 设为 `"none"`。

`maxTokens` 按每 token 约 3.5 个字符限制可见摘要。推理模型开启思考时，辅助函数会为推理多申请 32,768 tokens，申请总量受模型输出上限约束。若摘要或重读的文件仍然太大，可以用 [`bounded()`](./bounded) 做后备截断。

## 在日志中检查结果

返回新数组时，`defineCompaction` 会记录一条 `compaction` 事件。改写抛出普通异常时，它会记录错误并保留原历史。取消和 `OutOfFuel` 会继续向上抛出。

每次触发后都会检查压缩结果，即使改写失败或返回原数组。出现下列情况会产生 `compaction-violation` 事件。

- **`no-shrink`** 在 `messageTokens(after) >= messageTokens(before)` 时触发，说明压缩失败、未找到切分点或改写后体积没有减小。
- **`thrash`** 在 `messageTokens(after) + overhead(before) >= trigger - margin * ctx.window` 时触发（默认 `margin = THRASH_MARGIN = 0.05`），仅在存在诊断阈值时检查（来自 `windowUsed`、`remainingTokensBelow`、`pastWindow` 或显式 `trigger`），说明压缩后仍紧贴触发线、下一轮极可能再次抖动压缩。

契约检查仅做观测记录，不会拦截或篡改 `rewrite` 的返回值。开启 `--log runs/test` 运行后，可在 `events.jsonl` 与 `summary.json` 中查看压缩与违约记录。

```json title="events.jsonl（节选）"
{"t":18420,"event":"compaction","type":"compaction","name":"rolling-summary","phase":"remember","turn":9,"before":54120,"after":18450,"next":20310,"window":65536,"msgsBefore":28,"msgsAfter":9}
```
