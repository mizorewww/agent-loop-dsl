---
id: agent-and-core
slug: /reference/agent-and-core
title: start()、agent() 与核心 API
description: start() 会话、agent() 可选快捷方式、loop()、Program、Ctx、IO、World、guard() 与 piWorld() 的完整 API 参考。
---

`src/dsl.ts` 从单一入口统一导出了 `start()`、`agent()`、核心类型、内置 step、辅助函数以及全部 11 个内置 `styles`：

```ts
import {
  start, agent, CODING_AGENT, loop, guard, OutOfFuel, tally,
  type Session, type SessionOptions, type AgentSpec, type Program, type Run, type Result,
  type Roles, type Ctx, type IO, type World, type IOLog,
} from "./src/dsl";
```

## `start()` 与会话 API

`start()` 为显式编写的 `Program` 初始化一次运行会话，按与 `agent()` 相同的优先级合并 `run` 覆盖项，并返回驱动每轮循环所需的全部方法：

```ts
function start(
  task: string,
  run: Run,
  options?: {
    system?: string;
    tools?: Toolset;
    window?: number;
    view?: Rewrite | Rewrite[];
    remember?: Rewrite | Rewrite[];
  },
): Session;
```

### 选项与 `run` 覆盖优先级

- `tools`：`run.tools ?? options?.tools ?? direct`（命令行 `--tools` 优先于 `options.tools`）。
- `system`：基础值为 `options?.system ?? CODING_AGENT`；若当前生效的 `Toolset` 包含 `guidelines`，二者以 `"\n\n"` 拼接。
- `window`：`run.window ?? options?.window ?? run.io.model.contextWindow`（CLI 总会设置 `run.window`，未指定 `--window` 时取模型窗口）。
- `options.view` 是 `session.view` 的默认改写。`options.remember` 是 `session.remember` 和 `session.recover` 共用的默认改写。调用时传入第三个参数可单次替换默认值，传入 `[]` 可跳过该次默认改写。
- `run.remember` 是宿主提供的包装函数（例如 `--bounded`），仍作用于选定的历史改写，包括 `[]`。取消信号来自 `run.signal`。

### 会话属性与方法

- **`session.task`**（`AgentMessage`）：由 `task` 构造的初始用户消息，同时记录为 `ctx.task` 供 `bounded()` 固定保留。
- **`session.ask(history: Messages, prompt: string): Promise<string>`**：通过 `askInContext` 在当前对话上下文中向模型提问并关闭工具调用（`toolChoice: "none"`），常用于循环前生成计划。上下文溢出或模型无可见文本时回退到带外 `summarize`。消耗 `io.llm` fuel，**不**发出 `turn` 事件。
- **`session.view(history: Messages, turn: number, rewrites?: Rewrite | Rewrite[]): Promise<Messages>`**：以 `phase: "view"` 与当前 `turn` 运行投影改写，返回当轮临时 `Messages`（请绑定到 `const context`）。自定义改写也应避免原地修改 `history`。随后应把 `context` 同时传给 `session.query(context)` 与 `session.execute(reply, context, turn)`，而只向 `history` 追加消息。内部的 `defineCompaction` 会发出 `phase: "view"` 的 `compaction` 事件（计入 `summary.json` 的 `projections`）。
- **`session.query(context: Messages): Promise<AssistantMessage>`**：携带会话的 `system`、`context`、当前 `Toolset` 声明的工具与 `run.signal` 调用一次 `run.io.llm`。消耗 1 单位 fuel 并发出 `llm` 事件，但**不递增或提交轮次**，也**不发出 `turn` 事件**。
- **`session.isOverflow(reply: AssistantMessage): boolean`**：优先调用 `run.io.isOverflow(reply)`。若未提供，则用 Pi 的检测器和 `run.io.model.contextWindow` 判断输入是否溢出。
- **`session.execute(reply: AssistantMessage, context: Messages, turn: number, options?: { parallel?: boolean }): Promise<ToolResultMessage[]>`**：以当轮模型实际看到的 `context`（工具上下文为 `{ assistant: reply, messages: [...context, reply] }`）执行 `reply` 中的工具调用。调用后会**清零连续溢出计数**，并始终发出 **1** 条 `{ type: "turn", turn, reply, results }` 事件——即使 `reply` 不含工具调用（此时 `results` 为 `[]`）。若回复因达到输出上限被截断（`stopReason === "length"`），返回错误 `ToolResultMessage` 而不执行可能残缺的参数；调用未声明的工具时返回 `Tool <name> not found` 错误结果。
- **`session.remember(history: Messages, turn: number, rewrites?: Rewrite | Rewrite[]): Promise<Messages>`**：在非终止轮次末尾以 `phase: "remember"` 与当前 `turn` 运行可选改写（支持单个 `Rewrite`、`Rewrite[]` 数组从左到右串联，或默认的 `options.remember`）。若设置了 `run.remember`（如 `--bounded`），会自动包裹整个改写结果。调用后请重新赋值给 `history`。
- **`session.recover(history: Messages, turn: number, rewrites?: Rewrite | Rewrite[]): Promise<Messages | undefined>`**：在 `session.isOverflow(reply)` 为 `true` 时调用。以 `phase: "remember"` 与 `overflow: true` 运行可选改写（单个 `Rewrite`、数组或默认的 `options.remember`，同样受 `run.remember` 包裹——因此开启 `--bounded` 时即使 `none` style 不传改写也能尝试恢复）。若改写后 `messageTokens(compacted) < messageTokens(history)` 且连续溢出重试不超过 `2` 次，返回缩小后的 `Messages` 供下一轮重试；否则返回 `undefined`，由调用方退出并返回 `reason: "context_overflow"`。

### 错误、轮次与事件契约

- **错误传播**：`OutOfFuel`（CLI 退出码 `2`）和 `run.signal` 中断错误会穿透 `ask`、`view`、`query`、`execute`、`remember`、`recover` 直接抛出。非溢出的模型接口错误（`stopReason === "error"`）会在 `piWorld` 的 `llm()` 中抛出；真实的上下文窗口溢出则作为 `AssistantMessage` 返回，交由 `session.isOverflow(reply)` 进入恢复分支。`defineCompaction` 内部捕获除 `OutOfFuel` 与中断外的改写异常，记入 `compaction` 事件的 `error` 字段并保持原消息不变。
- **轮次与结束原因**：只有 `session.execute` 会提交 `turn` 事件；`session.query` 与 `session.recover` 不发出 `turn` 事件。`Result.reason` 只有两个值：`"completed"`（程序走到正常返回分支，默认仅表示模型停止调用工具，不自动等价于测试验证通过）与 `"context_overflow"`（`session.recover` 返回 `undefined` 后退出）。
- **事件流**：`io` 与会话方法共同产生如下带类型 `Event`（统计汇总与日志文件格式见[命令行、事件与日志](./cli-and-logs)）：

```ts
type Event =
  | { type: "llm"; req: LLMRequest; res: AssistantMessage; replayed: boolean }
  | { type: "tool"; call: ToolCall; res: ToolResult; replayed: boolean; parent?: string }
  | { type: "script"; call: ToolCall; res: ToolResultMessage; replayed: boolean }
  | { type: "read"; path: string; res: string | undefined; replayed: boolean }
  | { type: "turn"; turn: number; reply: AssistantMessage; results: ToolResultMessage[] }
  | {
      type: "compaction";
      name: string;
      phase: Phase;
      turn: number;
      before: number;
      after: number;
      next: number;
      window: number;
      msgsBefore: number;
      msgsAfter: number;
      messages: Messages;
      error?: string;
    }
  | {
      type: "compaction-violation";
      name: string;
      phase: Phase;
      turn: number;
      kind: "no-shrink" | "thrash";
      before: number;
      after: number;
      overhead: number;
      trigger: number | null;
      margin: number;
      window: number;
    }
  | {
      type: "bounded-fallback";
      name: string;
      phase: Phase;
      turn: number;
      before: number;
      after: number;
      overhead: number;
      limit: number;
      window: number;
      exceeded: boolean;
      messages: Messages;
    };
```

## `agent()`（可选快捷方式与兼容参考）

`agent()` 作为可选声明式快捷方式继续保留：它为五个 loop 角色填充默认编程 agent 实现并返回 `Program`。可以直接传入 `AgentSpec` 对象，也可传入无参工厂函数 `() => AgentSpec` 为每次运行分配独立的闭包状态（如需直接改写控制流，推荐使用上面的 `start()`；对照关系见[改写 Loop](../changing-the-loop)）：

```ts
function agent(spec: AgentSpec | (() => AgentSpec)): Program
```

### `AgentSpec`

- `system?`（`string`）：基础 system prompt，默认为 `CODING_AGENT`。若当前生效的 `Toolset` 包含 `guidelines`，二者会用 `"\n\n"` 拼接。
- `window?`（`number`）：传给各 compaction 触发器的 `ctx.window`（单位：token）。命令行 `--window`（`run.window`）优先级更高；均未指定时取 `run.io.model.contextWindow`。
- `tools?`（`Toolset`）：工具暴露方式（`direct` 或 `codemode({ mode })`）。命令行 `--tools`（`run.tools`）优先级更高；默认值为 `direct`。
- `init?`（`Rewrite | Rewrite[]`）：第 1 轮开始前对 `[ctx.task]` 从左到右执行一次（`ctx.phase = "init"`）。默认原样返回。
- `view?`（`Rewrite | Rewrite[]`）：每轮 `think` 之前从左到右执行（`ctx.phase = "view"`），生成当轮临时 `context`，不修改底层 `messages`。默认原样返回。
- `think?`（`Think`）：基于 `context` 请求模型。默认值为 `llm`。
- `act?`（`Act`）：执行 `reply` 中的工具调用。默认值为 `runTools()`。
- `stop?`（`Stop`）：在 `act` 之后判断 loop 是否结束。默认值为 `noToolCalls`。
- `remember?`（`Rewrite | Rewrite[]`）：每个未结束轮次末尾及真实窗口溢出时从左到右执行（`ctx.phase = "remember"`）。若设置了 `run.remember`（如命令行传入 `--bounded`），`run.remember` 会包裹整个串联后的 `remember` 函数。默认原样返回。

### `CODING_AGENT`

`src/agent.ts` 导出的默认 `system` 提示词常量：

```text
You are an autonomous coding agent working in a terminal. Use the tools (bash, read, edit, write) to inspect the repository, make changes, and verify them by running code or tests. Work until the task is fully done, then reply with a short summary and no tool calls. Never ask the user questions.
```

## `loop()` 与角色类型

`agent()` 内部调用的五角色循环函数，同样保留导出以兼容已有代码。循环持续运行直到 `stop` 返回 `true`、窗口溢出恢复放弃、抛出 `OutOfFuel` 或 `ctx.signal` 中断：

```ts
function loop(r: Roles, messages: Messages, ctx: Ctx): Promise<Result>
```

### `Roles` 与函数签名

```ts
type Messages = AgentMessage[];

type Rewrite = (msgs: Messages, ctx: Ctx) => Messages | Promise<Messages>;
type Think = (context: Messages, ctx: Ctx) => Promise<AssistantMessage>;
type Act = (reply: AssistantMessage, ctx: Ctx) => Promise<ToolResultMessage[]>;
type Stop = (t: TurnInfo) => boolean;

interface TurnInfo {
  reply: AssistantMessage;
  results: ToolResultMessage[];
  messages: Messages;
  turn: number;
}

interface Roles {
  view: Rewrite;
  think: Think;
  act: Act;
  stop: Stop;
  remember: Rewrite;
}
```

## `Program`、`Run`、`Result` 与 `Ctx`

```ts
type Program = (task: string, run: Run) => Promise<Result>;

interface Run {
  io: IO;
  window?: number;
  tools?: Toolset;
  signal?: AbortSignal;
  remember?: (r: Rewrite) => Rewrite;
}

interface Result {
  messages: Messages;
  turns: number;
  reason: "completed" | "context_overflow";
}

type Phase = "init" | "view" | "remember";

interface Ctx {
  io: IO;
  system: string;
  tools: Toolset;
  window: number;
  turn: number;
  phase?: Phase;
  context?: Messages; // 在工具执行阶段填入当轮模型实际看到的上下文
  task?: AgentMessage; // 由 `start()` / `agent()` 填入，供 `bounded()` 固定保留初始任务
  attempt?: { declared: boolean; fired: boolean }; // 由 `bounded()` 内部传入以追踪压缩触发状态
  overflow?: boolean; // 真实模型窗口溢出触发 `recover` / `remember` 时为 true
  signal?: AbortSignal;
}
```

## `World`、`IO` 与 `Toolset`

```ts
type LLMOptions = Pick<
  SimpleStreamOptions,
  "toolChoice" | "maxTokens" | "reasoning" | "cacheRetention" | "temperature"
>;

interface LLMRequest {
  system?: string;
  messages: Messages;
  tools?: Tool[];
  options?: LLMOptions;
}

interface ToolContext {
  assistant: AssistantMessage;
  messages: Messages;
  parent?: string; // 嵌套脚本调用所属的 codemode toolCallId
}

type ToolResult = ToolResultMessage & { structuredContent?: unknown };
type ToolInfo = Pick<
  AgentTool<any>,
  "name" | "description" | "parameters" | "outputSchema" | "executionMode"
>;

interface World {
  llm(req: LLMRequest, signal?: AbortSignal): Promise<AssistantMessage>;
  tool(call: ToolCall, ctx: ToolContext, signal?: AbortSignal): Promise<ToolResult>;
  readFile(path: string, signal?: AbortSignal): Promise<string | undefined>;
  model: Model<Api>;
  tools: readonly ToolInfo[];
  thinking?: string;
  isOverflow?(reply: AssistantMessage): boolean;
}

interface IO extends World {
  emit(e: Event): void;
  script(call: ToolCall, run: () => Promise<ToolResultMessage>): Promise<ToolResultMessage>;
}

type LocalTool = (
  call: ToolCall,
  reply: AssistantMessage,
  ctx: Ctx,
) => Promise<ToolResultMessage>;

interface Toolset {
  name: string;
  declare(world: readonly ToolInfo[]): Tool[];
  local?: Record<string, LocalTool>;
  guidelines?: string;
}
```

同时重导出了 `@earendil-works/pi-agent-core` 与 `@earendil-works/pi-ai` 的消息类型：`AgentMessage`、`AssistantMessage`、`Tool`、`ToolCall`、`ToolResultMessage`。

## `guard()`、`OutOfFuel`、`IOLog` 与 `tally()`

`guard()` 为底层 `World` 加上受管调用的 fuel 计量、`IOLog` 录制、前缀重放与事件分发：

```ts
function guard(
  world: World,
  o: {
    fuel: number;
    emit?: (e: Event) => void;
    record?: IOLog;
    replay?: IOLog;
  },
): IO & { fuelLeft(): number }

class OutOfFuel extends Error {}

type IOLog = {
  kind: "llm" | "tool" | "read" | "script";
  req: unknown;
  res: unknown;
  nested?: number;
  done?: boolean;
}[];
```

- **Fuel 计量边界**：每次 `llm`、`tool`、`readFile` 或 `script` 调用扣减 1 单位 fuel（`script` 内的嵌套 `io.tool` 调用各自再扣减 1 单位；`emit` 消耗 0 单位），耗尽时抛出 `OutOfFuel`。`guard()` 限制的是**经过 `io` 的受管调用总数**，并不控制不调用 `io` 的任意 TypeScript 代码是否终止。
- **回放契约**：当传入 `replay` 时，只要请求与录制中已完成的条目匹配（比较时忽略 `timestamp`），`guard()` 直接返回录制结果而不触发底层 `World`——因此**被回放的工具调用不会在磁盘上产生实际文件或命令副作用**。一旦遇到不匹配或未完成的条目，回放立即结束，后续调用切换为实时访问 `world`。
- **`fuelLeft()`**：返回剩余可用 fuel（最小为 `0`）。
- **`tally()`**：返回 `{ add: (e: Event) => void, stats }`，用于汇总写出到 `summary.json` 的各项统计指标（字段定义见[命令行、事件与日志](./cli-and-logs)）。

## `src/pi.ts` 宿主环境构造器

当你在自建宿主脚本而非 `dslh` 中嵌入本库时，可从 `./src/pi` 导入基于 `pi-sdk` 的真实 `World` 构造函数：

```ts
import { DEFAULT_RETRY, piWorld, resolveModel, withThinking, type PiWorldOptions } from "./src/pi";
```

- `resolveModel(spec: string, endpoint: () => EndpointConfig)`：`"provider/id"` 在 `pi-ai` 内置目录中存在时直接返回该模型；否则调用 `endpoint()`，并以其中的 `baseUrl`、`contextWindow`、`maxTokens`、`reasoning`、`thinkingLevelMap` 与 `cost` 构造兼容 OpenAI 接口的 `"openai-compatible"` provider，密钥读取 `OPENAI_API_KEY`。
- `endpointConfig(flags, env = process.env): EndpointConfig`：从命令行参数与环境变量读取接口模型配置（`ENDPOINT_SETTINGS` 列出每项对应的参数与变量名）。缺少 `OPENAI_BASE_URL`、`DSLH_MODEL_CONTEXT_WINDOW` 或 `DSLH_MODEL_MAX_TOKENS` 时报错。
- `piWorld(o: PiWorldOptions): World`：以 `o.cwd` 为工作目录创建绑定四个编程工具（`read`、`bash`、`edit`、`write`）的 `World`，内置 `retryAssistantCall` 重试策略（`DEFAULT_RETRY = { enabled: true, maxRetries: 4, baseDelayMs: 2000 }`）、单次请求超时 `timeoutMs` 以及全局 `thinking` 档位（设为 `"off"` 时清空 `reasoning`，其余档位覆盖单次请求的 `options.reasoning`）。
