---
id: concepts
title: 核心概念
sidebar_position: 2
---

# 核心概念

整个 DSL 的核心抽象定义在 `src/core/types.ts`、`src/core/run.ts`、`src/loop.ts` 与 `src/agent.ts` 四个文件中。消息结构直接复用 `pi-sdk` 的 `AgentMessage`（包含 `user`、`assistant`、`toolResult`、`compactionSummary`、`custom` 等变体），不额外发明中间消息表示。

## 1. `World` 与 `IO`：能力边界

程序与外部世界交互的唯一通道是 `World` 接口。除了模型元信息 `model` 与工具声明列表 `tools`（只读描述）外，程序只能发起三类外部动作：调用模型 `llm`、执行工具 `tool`、直接读取文件 `readFile`。

```ts title="src/core/types.ts"
/** The world: the only things a program can do. Every call burns fuel and is recorded. */
export interface World {
  llm(req: LLMRequest, signal?: AbortSignal): Promise<AssistantMessage>;
  tool(call: ToolCall, ctx: ToolContext, signal?: AbortSignal): Promise<ToolResultMessage>;
  /** Current contents of a file (Claude Code re-reads files after compacting); undefined if unreadable. */
  readFile(path: string, signal?: AbortSignal): Promise<string | undefined>;
  /** Descriptions only: the model behind `llm` and the tools behind `tool`. */
  model: Model<Api>;
  tools: readonly { name: string; executionMode?: ToolExecutionMode }[];
}

/** The world as a program sees it: guarded by fuel and record/replay, plus a typed event sink. */
export interface IO extends World { emit(e: Event): void }
```

在运行时，`src/core/run.ts` 中的 `guard(world, { fuel, emit, record, replay })` 将真实的 `piWorld`（或测试中的 `fakeWorld`）包装为传给程序的 `IO`：

- **燃料扣减（Fuel）**：每次 `llm`、`tool` 或 `readFile` 调用消耗 `1` 单位 `fuel`；耗尽时立即抛出 `OutOfFuel`，从机制上保证任意程序必然终止。
- **录制与重放（Record / Replay）**：每次调用在发起瞬间（`await` 之前）在 `record` 日志中占好槽位，保证并行工具调用的重放顺序稳定；`replay` 模式下只要请求签名（忽略 `timestamp` 字段）匹配就返回录制结果，一旦分叉立即无缝切回真实调用。
- **类型化事件（`Event`）**：无论是真实执行还是重放执行，`guard` 都会向 `emit` 发出统一的 `llm` / `tool` / `read` 事件，`loop` 与 `defineCompaction` 则发出 `turn` 与 `compaction` 事件，由 `tally()` 汇总为 `summary.json` 指标。

## 2. `Ctx`：角色上下文

除显式传递的消息数据外，每个角色都会收到一个 `Ctx` 对象，携带能力句柄、系统提示词、触发压缩所参照的窗口大小与当前阶段标记：

```ts title="src/core/types.ts"
export type Phase = "init" | "view" | "remember";

/** Everything a role gets besides its data. */
export interface Ctx {
  io: IO;
  system: string;
  /** Context window that compaction triggers measure against (agent config / --window). */
  window: number;
  turn: number;
  phase?: Phase;
  /** What the model saw this turn (set for `act`). */
  context?: Messages;
  /** The last request overflowed the real context window: compactions fire regardless of `when`. */
  overflow?: boolean;
  signal?: AbortSignal;
}
```

注意区分两个窗口概念：`ctx.io.model.contextWindow` 是底层模型真实的物理上限（用于判定是否发生 `isContextOverflow`），而 `ctx.window`（可通过 CLI `--window` 覆盖，如实验中的 `65536`）是 compaction 策略计算触发阈值所参照的逻辑预算窗口。

## 3. 五个角色：`view → think → act → stop → remember`

一个智能体循环由五个职责正交的角色构成，数据在它们之间显式流动，核心实现就是完整的 `src/loop.ts`：

```ts title="src/loop.ts"
export interface Roles { view: Rewrite; think: Think; act: Act; stop: Stop; remember: Rewrite }

export async function loop(r: Roles, messages: Messages, ctx: Ctx): Promise<Result> {
  let overflows = 0;
  for (let turn = 1; ; turn++) {
    ctx.turn = turn;
    const context = await r.view(messages, ctx);
    const reply = await r.think(context, ctx);

    if (isContextOverflow(reply, ctx.io.model.contextWindow)) {
      // Too big for the real model: compact instead of retrying; give up if that does not shrink or keeps overflowing.
      const compacted = await r.remember(messages, { ...ctx, overflow: true });
      if (++overflows > 2 || tokens(compacted) >= tokens(messages)) return { messages, turns: turn, reason: "context_overflow" };
      messages = compacted;
      continue;
    }

    overflows = 0;
    const results = await r.act(reply, { ...ctx, context });
    messages = [...messages, reply, ...results];
    ctx.io.emit({ type: "turn", turn, reply, results });

    if (r.stop({ reply, results, messages, turn })) return { messages, turns: turn, reason: "completed" };
    messages = await r.remember(messages, ctx);
  }
}
```

各角色的类型签名与职责如下：

| 角色 | 类型签名 | 默认实现（`agent()`） | 职责说明 |
| :--- | :--- | :--- | :--- |
| `init` | `Rewrite`（循环开始前执行一次） | 恒等映射 | 在首轮前初始化或扩充 `[user(task)]`（例如 `plan` 生成初始计划） |
| `view` | `Rewrite`: `(msgs, ctx) => msgs'` | 恒等映射 | **非破坏性投影**：计算模型在本轮看到的 `context`，不修改底层 `messages` |
| `think` | `Think`: `(context, ctx) => Promise<AssistantMessage>` | `llm` | 将 `context` 与 `ctx.system` 发送给模型（启用工具声明） |
| `act` | `Act`: `(reply, ctx) => Promise<ToolResultMessage[]>` | `runTools()` | 解析并执行 `reply` 中的工具调用（支持并行/串行与 `length` 截断保护） |
| `stop` | `Stop`: `(TurnInfo) => boolean` | `noToolCalls` | 根据本轮回复、工具结果、完整历史与轮次判断是否结束循环 |
| `remember` | `Rewrite`: `(msgs, ctx) => msgs'` | 恒等映射 | **破坏性重写**：在未停止的轮次末尾永久改写 `messages`（摘要、截断、错误反思） |

### 单轮执行流程图

```mermaid
flowchart TD
  Start["进入第 turn 轮 (messages)"] --> View["view(messages, ctx) → context
非破坏性投影 (phase = 'view')"]
  View --> Think["think(context, ctx) → reply
调用 io.llm"]
  Think --> CheckOverflow{"isContextOverflow?"}

  CheckOverflow -- "是 (超出物理窗口)" --> OverflowCompact["remember(messages, { ...ctx, overflow: true })
强制触发压缩"]
  OverflowCompact --> CheckShrink{"overflows <= 2 且
tokens(compacted) < tokens(messages)?"}
  CheckShrink -- "是: messages = compacted" --> View
  CheckShrink -- "否: 无法继续缩小" --> ExitOverflow["返回 Result (reason: 'context_overflow')"]

  CheckOverflow -- "否" --> Act["act(reply, { ...ctx, context }) → results
调用 io.tool"]
  Act --> Commit["提交本轮记录:
messages = [...messages, reply, ...results]
并发出 'turn' 事件"]
  Commit --> Stop{"stop({ reply, results, messages, turn })?"}
  Stop -- "是 (例如无工具调用)" --> ExitCompleted["返回 Result (reason: 'completed')
最终回复不被 remember 压缩"]
  Stop -- "否" --> Remember["remember(messages, ctx) → messages
破坏性重写 (phase = 'remember')"]
  Remember --> NextTurn["turn + 1"]
  NextTurn --> View
```

## 4. `Rewrite`：统一的上下文变换原语

`init`、`view` 与 `remember` 共享同一个函数类型 `Rewrite`：

```ts title="src/core/types.ts"
/** A context rewrite. In `view` it is a projection (the transcript is untouched); in `remember` it is destructive. */
export type Rewrite = (msgs: Messages, ctx: Ctx) => Messages | Promise<Messages>;
```

同一个 `Rewrite` 函数（例如 `truncate()` 或 `maskObservations()`）既可以放进 `view`，也可以放进 `remember`：

- 放在 **`view`** 时，它的输出只传给当轮的 `think`，`messages` 原封不动；`tally()` 将其计入 `projections`。
- 放在 **`remember`** 时，它的输出直接覆盖下一轮的 `messages`（即 `history_t = f(history_{t-1})`）；`tally()` 将其计入 `compactions`，同时 `cli.ts` 向会话文件写入一条 `dslh.compaction` 记录。

在 `agent(spec)` 中，`init`、`view` 和 `remember` 均可接收单个 `Rewrite` 或 `Rewrite[]` 数组，`chain()` 会按从左到右的顺序依次管道执行，并自动注入对应的 `ctx.phase`。

## 5. `agent(spec)` 与 `Program`：组合与封装

`agent(spec)` 为标准 coding agent 填好了全部默认角色（`CODING_AGENT` 系统提示词、`llm`、`runTools()`、`noToolCalls`），因此一个具体的 `style` 只需声明它与默认行为的差异；若传入工厂函数 `agent(() => spec)`，每次运行都会重新求值闭包，从而安全持有单次运行私有的可变状态（如 `plan-execute` 中的当前计划字符串）。

`agent()` 的返回值类型是顶层的 `Program`：

```ts title="src/core/types.ts"
export interface Result { messages: Messages; turns: number; reason: "completed" | "context_overflow" }
export interface Run { io: IO; window?: number; signal?: AbortSignal }

/** A whole agent: runs under the core's fuel and record/replay, and can call other programs with the same `run`. */
export type Program = (task: string, run: Run) => Promise<Result>;
```

因为 `Program` 只是一个接收 `(task, run)` 的普通异步函数，**程序之间可以直接组合**：外层 `Program` 可以将同一个 `run`（或缩小 `window` 后的 `{ ...run, window: 16384 }`）传给子 `Program`，子智能体消耗同一个 `io` 的 `fuel`，并自动纳入同一份重放日志与成本统计。

## 6. 系统分层架构

从命令行入口 `dslh` 到最底层的原子步骤，各模块保持严格的单向依赖（纯 DSL 层 `core/`、`loop.ts`、`agent.ts`、`steps/`、`styles/` 完全不依赖文件系统或真实网络）：

```mermaid
flowchart TB
  N_CLI["cli.ts (dslh)
CLI 参数解析 · SessionManager 会话落盘 · events.jsonl / summary.json"]
  N_PI["pi.ts (piWorld / resolveModel)
模型目录与 Ollama 映射 · retryAssistantCall · runToolCall · readFile"]
  N_GUARD["core/run.ts (guard / tally)
包装 World → IO · 扣减 fuel · record/replay 匹配 · 发出类型化 Event"]
  N_STYLES["styles/
单文件实验配置 (pi / codex / claude-code / swe-agent / gemini-cli / openhands / plan-execute)"]
  N_AGENT["agent.ts (agent)
注入默认角色 · 数组串联 chain(phase) · 每次运行创建独立闭包"]
  N_LOOP["loop.ts (loop)
view → think → (overflow 分支) → act → commit → stop → remember"]
  N_STEPS["steps/ + lib/compaction.ts
原子步骤与 defineCompaction 词表 (tokens, splitByTokens, mask, summarize, askInContext)"]

  N_CLI --> N_PI
  N_CLI --> N_GUARD
  N_PI --> N_GUARD
  N_CLI --> N_STYLES
  N_STYLES --> N_AGENT
  N_AGENT --> N_LOOP
  N_STYLES --> N_STEPS
  N_AGENT --> N_STEPS
  N_LOOP --> N_GUARD
  N_STEPS --> N_GUARD
```
