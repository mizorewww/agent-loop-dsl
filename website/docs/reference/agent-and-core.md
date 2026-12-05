---
id: agent-and-core
slug: /reference/agent-and-core
title: agent() 与核心 API
description: agent()、AgentSpec、loop()、Program、Ctx、IO、World、guard() 与 piWorld() 的完整 API 参考。
---

`src/dsl.ts` 从单一入口统一导出了所有核心构造函数、类型、内置 step、辅助函数以及 `styles`：

```ts
import {
  agent, CODING_AGENT, loop, guard, OutOfFuel, tally,
  type AgentSpec, type Program, type Run, type Result,
  type Roles, type Ctx, type IO, type World, type IOLog,
} from "./src/dsl";
```

## `agent()`

为每个 loop 角色填充默认编程 agent 实现并返回 `Program`。可以直接传入 `AgentSpec` 对象，也可传入无参工厂函数 `() => AgentSpec` 为每次运行分配独立的闭包状态：

```ts
function agent(spec: AgentSpec | (() => AgentSpec)): Program
```

### `AgentSpec`

- `system?` (`string`)：基础 system prompt，默认为 `CODING_AGENT`。若当前生效的 `Toolset` 包含 `guidelines`，二者会用 `"\n\n"` 拼接。
- `window?` (`number`)：传给各 compaction 触发器的 `ctx.window`（单位：token）。命令行 `--window`（`run.window`）优先级更高；均未指定时取 `run.io.model.contextWindow`。
- `tools?` (`Toolset`)：工具暴露方式（`direct` 或 `codemode({ mode })`）。命令行 `--tools`（`run.tools`）优先级更高；默认值为 `direct`。
- `init?` (`Rewrite | Rewrite[]`)：第 1 轮开始前对 `[ctx.task]` 从左到右执行一次（`ctx.phase = "init"`）。默认原样返回。
- `view?` (`Rewrite | Rewrite[]`)：每轮 `think` 之前从左到右执行（`ctx.phase = "view"`），生成当轮临时 `context`，不修改底层 `messages`。默认原样返回。
- `think?` (`Think`)：基于 `context` 请求模型。默认值为 `llm`。
- `act?` (`Act`)：执行 `reply` 中的工具调用。默认值为 `runTools()`。
- `stop?` (`Stop`)：在 `act` 之后判断 loop 是否结束。默认值为 `noToolCalls`。
- `remember?` (`Rewrite | Rewrite[]`)：每个未结束轮次末尾及真实窗口溢出时从左到右执行（`ctx.phase = "remember"`）。若设置了 `run.remember`（如命令行传入 `--bounded`），`run.remember` 会包裹整个串联后的 `remember` 函数。默认原样返回。

### `CODING_AGENT`

`src/agent.ts` 导出的默认 `system` 提示词常量：

```text
You are an autonomous coding agent working in a terminal. Use the tools (bash, read, edit, write) to inspect the repository, make changes, and verify them by running code or tests. Work until the task is fully done, then reply with a short summary and no tool calls. Never ask the user questions.
```

## `loop()` 与角色类型

执行五角色循环，直到 `stop` 返回 `true`、窗口溢出恢复放弃、抛出 `OutOfFuel` 或 `ctx.signal` 中断：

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
  context?: Messages; // 在 `act` 阶段填入当轮 `think` 实际看到的上下文
  task?: AgentMessage; // 由 `agent()` 填入，供 `bounded()` 固定保留初始任务
  attempt?: { declared: boolean; fired: boolean }; // 由 `bounded()` 内部传入以追踪压缩触发状态
  overflow?: boolean; // 真实模型窗口溢出触发 `remember` 时为 true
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

`guard()` 为底层 `World` 加上 fuel 计量、`IOLog` 录制、确定性前缀重放与事件分发：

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

- `fuelLeft()`：返回剩余可用 fuel（最小为 `0`）。
- `tally()`：返回 `{ add: (e: Event) => void, stats }`，用于汇总写出到 `summary.json` 的各项统计指标（字段定义见[命令行、事件与日志](./cli-and-logs)）。

## `src/pi.ts` 宿主环境构造器

当你在自建宿主脚本而非 `dslh` 中嵌入本库时，可从 `./src/pi` 导入基于 `pi-sdk` 的真实 `World` 构造函数：

```ts
import { DEFAULT_RETRY, piWorld, resolveModel, withThinking, type PiWorldOptions } from "./src/pi";
```

- `resolveModel(spec: string, endpoint: () => EndpointConfig)`：`"provider/id"` 在 `pi-ai` 内置目录中存在时直接返回该模型；否则调用 `endpoint()`，并以其中的 `baseUrl`、`contextWindow`、`maxTokens`、`reasoning`、`thinkingLevelMap` 与 `cost` 构造兼容 OpenAI 接口的 `"openai-compatible"` provider，密钥读取 `OPENAI_API_KEY`。
- `endpointConfig(flags, env = process.env): EndpointConfig`：从命令行参数与环境变量读取接口模型配置（`ENDPOINT_SETTINGS` 列出每项对应的参数与变量名）。缺少 `OPENAI_BASE_URL`、`DSLH_MODEL_CONTEXT_WINDOW` 或 `DSLH_MODEL_MAX_TOKENS` 时报错。
- `piWorld(o: PiWorldOptions): World`：以 `o.cwd` 为工作目录创建绑定四个编程工具（`read`、`bash`、`edit`、`write`）的 `World`，内置 `retryAssistantCall` 重试策略（`DEFAULT_RETRY = { enabled: true, maxRetries: 4, baseDelayMs: 2000 }`）、单次请求超时 `timeoutMs` 以及全局 `thinking` 档位（设为 `"off"` 时清空 `reasoning`，其余档位覆盖单次请求的 `options.reasoning`）。
