---
id: writing-styles
title: 编写自己的 Style / Compaction
sidebar_position: 5
---

# 编写自己的 Style / Compaction

在 `agent-loop-dsl` 中，编写新的上下文压缩策略或控制流风格不需要改动核心循环，也不需要重新编译二进制——所有构建块都汇总在 `src/dsl.ts` 中。

---

## 1. Compaction 词表速查

`src/lib/compaction.ts` 与 `src/lib/msg.ts` 提供了一组紧凑的原语，内置的所有压缩步骤都是用这组词表写成的：

| 函数 | 签名概览 | 作用与注意事项 |
| :--- | :--- | :--- |
| `defineCompaction` | `({ name, when, rewrite }) => Rewrite` | 包装一个 `Rewrite`：自动检查 `when`（及 `remember` 阶段的 `ctx.overflow` 强制触发），在消息变化时发出 `compaction` 事件，并在普通错误时安全回退为原消息（`OutOfFuel` 与 `AbortSignal` 仍向上抛出）。 |
| `tokens` | `(msgs: Messages) => number` | **完整上下文 token 估算**：调用 `estimateContextTokens`，锚定在最新有效 `AssistantMessage.usage`（含 system prompt 与工具 schema 开销）上。仅用于完整历史 `msgs`。 |
| `estimate` | `(msgs: Messages) => number` | **单条/切片消息估算**：对每条消息调用 `estimateTokens` 求和，绝不锚定整轮请求的 `usage`。计算局部子列表（如 `head` 或保留比例）时必须用 `estimate` 而非 `tokens`。 |
| `overWindow` | `(fraction: number) => (msgs, ctx) => boolean` | 常用触发器：`tokens(msgs) > fraction * ctx.window`。 |
| `splitByTokens` | `(msgs, keepRecentTokens) => [Messages, Messages]` | 调用 `pi-sdk` 的 `findCutPoint`，返回 `[older, recent]`；保证 `recent` 绝不以孤立的 `toolResult` 开头。 |
| `keepLastTokens` | `(msgs, budget) => Messages` | 从后往前按单条 `estimateTokens` 累加，返回不超过 `budget` tokens 的最新消息子序列（保持原序）。 |
| `mask` | `(m, text, msgs) => M` | 用占位文本替换消息内容，并用 `stampAfter(msgs)` 重新打上确定性时间戳，使后续 token 估算不再锚定于遮罩前的旧 `usage`。 |
| `summarize` | `(msgs, instructions, ctx) => Promise<string>` | **Out-of-band 摘要**：通过 `serializeConversation` 将对话序列化进单条提示词，不声明工具且设置 `cacheRetention: "none"`。上下文已溢出时依然可用。 |
| `askInContext` | `(msgs, prompt, ctx, { system? }) => Promise<string>` | **In-context 摘要/提问**：在原对话末尾追加 `user(prompt)`，保持 `tools: true` 以复用前缀 KV cache，同时设 `toolChoice: "none"` 禁用工具调用；若 `ctx.overflow` 为真或本次调用溢出，自动回退到 `summarize()`。 |
| `handoffMessage` | `(kind, text, after) => AgentMessage` | 构造 `role: "custom"`（`customType: kind`）的程序注入消息（摘要、重读文件、反思提示）。模型侧渲染为用户消息，但不会污染 `m.role === "user"` 过滤器；内部调用 `stampAfter(after)` 保证重放确定性。 |
| `extractXmlTag` | `(text, tag) => string \| undefined` | 提取文本中最后一个完整 `<tag>...</tag>` 的内部文本（常用于剥离 `<analysis>` 思维链、提取 `<summary>`）。 |

> **切记重放确定性原则**：在自定义步骤中构造任何新消息时，请始终使用 `handoffMessage(kind, text, msgs)`、`user(text, msgs)` 或 `stampAfter(msgs)`，切勿直接调用 `Date.now()`，否则会破坏 `--replay` 下的 `usage` 锚定与压缩触发时机。

---

## 2. 用 `defineCompaction` 编写自定义压缩器

`defineCompaction` 的核心实现位于 `src/lib/compaction.ts`：

```ts title="src/lib/compaction.ts"
export function defineCompaction(c: { name: string; when: (msgs: Messages, ctx: Ctx) => boolean; rewrite: Rewrite }): Rewrite {
  return async (msgs, ctx) => {
    if (!(ctx.overflow && ctx.phase === "remember") && !c.when(msgs, ctx)) return msgs;
    const log = (out: Messages, error?: string) => ctx.io.emit({
      type: "compaction", name: c.name, phase: ctx.phase ?? "remember", turn: ctx.turn, before: tokens(msgs),
      after: tokens(out), msgsBefore: msgs.length, msgsAfter: out.length, messages: out, ...(error ? { error } : {}),
    });
    try {
      const out = await c.rewrite(msgs, ctx);
      if (out !== msgs) log(out);
      return out;
    } catch (e) {
      if (e instanceof OutOfFuel || ctx.signal?.aborted) throw e;
      log(msgs, e instanceof Error ? e.message : String(e));
      return msgs;
    }
  };
}
```

下面编写一个自定义的“保留首条任务 + 最近 25% 原始尾部 + 对话内结构化摘要”的压缩步骤：

```ts title="selective-compact.ts"
import {
  askInContext,
  defineCompaction,
  estimate,
  extractXmlTag,
  handoffMessage,
  overWindow,
  splitByTokens,
} from "./src/dsl";

const PROMPT = `Summarize the completed exploration, exact file paths, and failed attempts inside <summary></summary> tags. Do not call tools.`;

export const selectiveCompact = ({ threshold = 0.75, tailFraction = 0.25 } = {}) =>
  defineCompaction({
    name: "selective",
    when: overWindow(threshold),
    async rewrite(msgs, ctx) {
      const task = msgs.find((m) => m.role === "user");
      const body = task ? msgs.filter((m) => m !== task) : msgs;
      const [older, recent] = splitByTokens(body, tailFraction * estimate(body));
      if (older.length === 0) return msgs;

      const raw = await askInContext(older, PROMPT, ctx);
      const summary = extractXmlTag(raw, "summary") ?? raw;
      return [
        ...(task ? [task] : []),
        handoffMessage("selective-summary", `<summary>\n${summary}\n</summary>`, msgs),
        ...recent,
      ];
    },
  });
```

注意这里的三处细节：
1. `splitByTokens` 保证了 `recent` 的第一条消息永远不会是失去对应 `toolCall` 的 `toolResult`；
2. 计算局部 `body` 的保留预算时使用了 `estimate(body)`，而不是锚定整轮请求 `usage` 的 `tokens(body)`；
3. 生成的摘要通过 `handoffMessage(..., msgs)` 插入，其时间戳确定性地递增为 `stampAfter(msgs)`。

---

## 3. 组合角色与运行期状态

拿到自定义 `Rewrite` 后，可以通过 `agent(spec)` 将它与内置步骤自由组合：

- **同一角色内串联**：`view`、`init`、`remember` 均接受数组 `[stepA, stepB]`，前一步返回的新消息列表会作为后一步的输入。
- **跨角色混合（投影 + 破坏性压缩）**：正如 **The Complexity Trap**（arXiv:2508.21433）建议的那样，可以把零成本的 `maskObservations` 放在 `view` 中遮罩日常长输出，再把 `selectiveCompact` 放在 `remember` 中处理长程窗口上限——因为 `view` 不改动底层 `messages`，当 `selectiveCompact` 触发时，摘要器依然能读到未被遮罩的完整工具输出。
- **单次运行私有状态**：传入工厂函数 `agent(() => { ... })`，利用闭包在 `init`、`view`、`stop`、`remember` 之间传递强类型状态：

```ts title="hybrid-style.ts"
import { agent, maskObservations, reflectOnErrors } from "./src/dsl";
import { selectiveCompact } from "./selective-compact";

export default agent(() => {
  let compactions = 0;
  return {
    view: maskObservations({ keepLast: 6 }),
    remember: [
      async (msgs, ctx) => {
        const next = await selectiveCompact({ threshold: 0.75 })(msgs, ctx);
        if (next !== msgs) compactions++;
        return next;
      },
      reflectOnErrors(3),
    ],
  };
});
```

由于 `agent()` 返回的是标准的 `Program = (task, run) => Promise<Result>`，你甚至可以编写一个元层 `Program`，先用小窗口子智能体做代码库定位，再把定位报告喂给主智能体执行修改，两者共享同一个 `run`（因此共享同一份 `fuel` 配额与重放日志）：

```ts title="two-stage-program.ts"
import type { Program } from "./src/dsl";
import { agent, maskObservations, piCompact, textOf } from "./src/dsl";

const scout = agent({ view: maskObservations({ keepLast: 4 }) });
const coder = agent({ remember: piCompact() });

export const twoStage: Program = async (task, run) => {
  const recon = await scout(
    `Inspect the repository and identify the root cause and target files for:\n${task}\nDo NOT edit files yet.`,
    { ...run, window: 32_768 },
  );
  const report = textOf(recon.messages.at(-1)!);
  return coder(`${task}\n\nReconnaissance notes:\n${report}`, run);
};
```

---

## 4. 使用 `--program` 直接加载外部策略

`dslh` 支持通过 `--program <file.ts>` 直接运行任意外部 TypeScript 文件，无需将其注册进 `src/styles/index.ts`。外部文件支持两种导出形式（见 `src/cli.ts` 中的 `loadProgram()`）：

### 方式一：导出 `program(dsl)`（推荐，兼容独立编译二进制）

当把 `dslh` 编译为无 `node_modules` 的单文件 Linux 二进制（`dist/dslh-linux-x64`，用于拷贝进 Docker 评测容器）时，容器外部挂载的策略文件无法 `import` 仓库源码路径。为此，`cli.ts` 会将整个 `src/dsl.ts` 命名空间作为参数传给导出的 `program(d)` 函数：

```ts title="/tmp/my-policy.ts"
import type * as DSL from "./src/dsl"; // 仅开发期类型提示，运行时零外部依赖

export const program = (d: typeof DSL) =>
  d.agent({
    view: d.maskObservations({ keepLast: 4 }),
    remember: [
      d.truncate({ threshold: 0.8, target: 0.5 }),
      d.reflectOnErrors(2),
    ],
  });
```

即使去掉顶部的 `import type`，纯 JavaScript/TypeScript 单行写法也能直接在编译后的二进制中运行：

```ts title="/tmp/one-liner.ts"
export const program = (d) =>
  d.agent({ view: d.maskObservations({ keepLast: 3 }), remember: d.codexCompact({ threshold: 0.85 }) });
```

运行命令：

```bash
bun --env-file=.env src/cli.ts \
  --program /tmp/one-liner.ts \
  --instruction task.md \
  --model deepseek-v4.1-flash:1017 \
  --window 65536 \
  --log runs/custom
```

### 方式二：在源码树内导出 `export default`

如果在本地源码仓库环境下运行（`bun src/cli.ts`），也可以直接 `import` `./src/dsl` 并默认导出一个 `Program`（与 `src/styles/*.ts` 写法完全一致）：

```ts
import { agent, geminiCompact, maskObservations } from "./src/dsl";

export default agent({
  view: maskObservations({ keepLast: 6 }),
  remember: geminiCompact({ threshold: 0.6, preserve: 0.3 }),
});
```
