---
id: agent-and-core
slug: /reference/agent-and-core
title: agent() and Core API
description: API reference for agent(), AgentSpec, loop(), Program, Ctx, IO, World, guard(), and piWorld().
---

`src/dsl.ts` re-exports all core builders, types, steps, helpers, and `styles` from a single entrypoint:

```ts
import {
  agent, CODING_AGENT, loop, guard, OutOfFuel, tally,
  type AgentSpec, type Program, type Run, type Result,
  type Roles, type Ctx, type IO, type World, type IOLog,
} from "./src/dsl";
```

## `agent()`

Builds a `Program` with sensible coding-agent defaults for every loop role. Pass an `AgentSpec` object, or a zero-argument factory `() => AgentSpec` to allocate fresh closure state per run:

```ts
function agent(spec: AgentSpec | (() => AgentSpec)): Program
```

### `AgentSpec`

- `system?` (`string`): Base system prompt. Default: `CODING_AGENT`. If the active `Toolset` defines `guidelines`, they are appended separated by `"\n\n"`.
- `window?` (`number`): Context window size (in tokens) passed as `ctx.window` to compaction triggers. Overridden by `run.window` (`dslh --window`); defaults to `run.io.model.contextWindow`.
- `tools?` (`Toolset`): Tool exposure strategy (`direct` or `codemode({ mode })`). Overridden by `run.tools` (`dslh --tools`); defaults to `direct`.
- `init?` (`Rewrite | Rewrite[]`): Runs left to right on `[ctx.task]` once before turn 1 (`ctx.phase = "init"`). Default: identity.
- `view?` (`Rewrite | Rewrite[]`): Runs left to right before `think` on every turn (`ctx.phase = "view"`), producing a temporary `context` without mutating stored `messages`. Default: identity.
- `think?` (`Think`): Calls the model on `context`. Default: `llm`.
- `act?` (`Act`): Executes tool calls from `reply`. Default: `runTools()`.
- `stop?` (`Stop`): Decides whether the loop ends after `act`. Default: `noToolCalls`.
- `remember?` (`Rewrite | Rewrite[]`): Runs left to right after each non-stopping turn and on context overflow (`ctx.phase = "remember"`). If `run.remember` is set (for example, by `dslh --bounded`), `run.remember` wraps the chained `remember` rewrite. Default: identity.

### `CODING_AGENT`

Default `system` prompt string exported from `src/agent.ts`:

```text
You are an autonomous coding agent working in a terminal. Use the tools (bash, read, edit, write) to inspect the repository, make changes, and verify them by running code or tests. Work until the task is fully done, then reply with a short summary and no tool calls. Never ask the user questions.
```

## `loop()` and Role Types

Runs the five-role turn cycle until `stop` returns `true`, overflow recovery gives up, `OutOfFuel` is thrown, or `ctx.signal` aborts:

```ts
function loop(r: Roles, messages: Messages, ctx: Ctx): Promise<Result>
```

### `Roles` and Signatures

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

## `Program`, `Run`, `Result`, and `Ctx`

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
  context?: Messages; // populated during `act`: what `think` saw this turn
  task?: AgentMessage; // populated by `agent()`: pinned by `bounded()`
  attempt?: { declared: boolean; fired: boolean }; // set internally by `bounded()`
  overflow?: boolean; // true when `loop()` calls `remember` after a real model overflow
  signal?: AbortSignal;
}
```

## `World`, `IO`, and `Toolset`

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
  parent?: string; // codemode toolCallId for nested script calls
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

Re-exported message types from `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai`: `AgentMessage`, `AssistantMessage`, `Tool`, `ToolCall`, `ToolResultMessage`.

## `guard()`, `OutOfFuel`, `IOLog`, and `tally()`

`guard()` wraps a `World` with a fuel counter, `IOLog` recording, deterministic prefix replay, and event emission:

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

- `fuelLeft()`: Returns remaining fuel clamped to `>= 0`.
- `tally()`: Returns `{ add: (e: Event) => void, stats }` accumulating the run statistics written to `summary.json` (see [CLI, Events, and Logs](./cli-and-logs)).

## `src/pi.ts` Host Builders

When embedding `agent-loop-dsl` in your own runner instead of `dslh`, import `piWorld` and `resolveModel` from `./src/pi`:

```ts
import { DEFAULT_RETRY, piWorld, resolveModel, withThinking, type PiWorldOptions } from "./src/pi";
```

- `resolveModel(spec: string, endpoint: () => EndpointConfig)`: Returns the model from `pi-ai`'s `builtinModels()` when `"provider/id"` is in the catalog. Otherwise it calls `endpoint()` and builds an OpenAI-compatible `"openai-compatible"` provider from that config's `baseUrl`, `contextWindow`, `maxTokens`, `reasoning`, `thinkingLevelMap` and `cost`. That provider authenticates via `OPENAI_API_KEY`.
- `endpointConfig(flags, env = process.env): EndpointConfig`: Reads the endpoint model's configuration from CLI flags and env vars. `ENDPOINT_SETTINGS` lists each setting's flag and variable. It throws when `OPENAI_BASE_URL`, `DSLH_MODEL_CONTEXT_WINDOW` or `DSLH_MODEL_MAX_TOKENS` is missing.
- `piWorld(o: PiWorldOptions): World`: Creates a `World` backed by `pi-coding-agent`'s four coding tools (`read`, `bash`, `edit`, `write`) rooted at `o.cwd`, `Models.completeSimple` with `retryAssistantCall` (`DEFAULT_RETRY = { enabled: true, maxRetries: 4, baseDelayMs: 2000 }`), optional per-request `timeoutMs`, and world-level `thinking` (`"off"` clears `reasoning`; any other level overrides per-request `options.reasoning`).
