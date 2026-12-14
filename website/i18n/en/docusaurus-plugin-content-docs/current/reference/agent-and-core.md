---
id: agent-and-core
slug: /reference/agent-and-core
title: start(), agent(), and Core API
description: API reference for start() sessions, the optional agent() shortcut, loop(), Program, Ctx, IO, World, guard(), and piWorld().
---

`src/dsl.ts` re-exports `start()`, `agent()`, core types, built-in steps, helpers, and all 11 built-in `styles` from a single entrypoint:

```ts
import {
  start, agent, CODING_AGENT, loop, guard, OutOfFuel, tally,
  type Session, type SessionOptions, type AgentSpec, type Program, type Run, type Result,
  type Roles, type Ctx, type IO, type World, type IOLog,
} from "./src/dsl";
```

## `start()` and Session API

`start()` initializes a session for an explicit `Program`, honoring `run` overrides with the same precedence as `agent()`, and returns the methods used to drive each turn:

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

### Options and `run` Override Precedence

- `tools`: `run.tools ?? options?.tools ?? direct` (CLI `--tools` overrides `options.tools`).
- `system`: Base prompt is `options?.system ?? CODING_AGENT`; if the active `Toolset` defines `guidelines`, they are appended separated by `"\n\n"`.
- `window`: `run.window ?? options?.window ?? run.io.model.contextWindow` (the CLI sets `run.window` to `--window` or the model window).
- `options.view` supplies the default for `session.view`. The default for both `session.remember` and `session.recover` is `options.remember`. A third argument to any of these methods replaces its default for that call. Pass `[]` to skip the default.
- `run.remember` is a host wrapper such as `--bounded`. It still wraps the selected history rewrite, including `[]`. Cancellation uses `run.signal`.

### Session Properties and Methods

- **`session.task`** (`AgentMessage`): The initial user message built from `task`, also recorded as `ctx.task` so `bounded()` can pin it.
- **`session.ask(history: Messages, prompt: string): Promise<string>`**: Asks the model in context via `askInContext` with tools disabled (`toolChoice: "none"`), typically for an initial plan before the loop. Falls back to out-of-band `summarize` on overflow or when no visible text is returned. Burns `io.llm` fuel and emits **no** `turn` event.
- **`session.view(history: Messages, turn: number, rewrites?: Rewrite | Rewrite[]): Promise<Messages>`**: Runs a projection `Rewrite` with `phase: "view"` and `turn`, returning a temporary `Messages` list (bind to `const context`). Custom rewrites must leave the input intact. Pass `context` to both `session.query(context)` and `session.execute(reply, context, turn)`, and append `reply` and `results` only to `history`. Compactions inside `view` emit `compaction` events with `phase: "view"` (counted in `summary.json` `projections`).
- **`session.query(context: Messages): Promise<AssistantMessage>`**: Sends one request through `run.io.llm` with the session's `system`, `context`, declared tools, and `run.signal`. Burns 1 fuel and emits an `llm` event, but **does not increment or commit a turn** and **does not emit a `turn` event**.
- **`session.isOverflow(reply: AssistantMessage): boolean`**: Uses `run.io.isOverflow(reply)` when provided. Otherwise Pi checks for input overflow using `run.io.model.contextWindow`.
- **`session.execute(reply: AssistantMessage, context: Messages, turn: number, options?: { parallel?: boolean }): Promise<ToolResultMessage[]>`**: Executes tool calls in `reply` using `context` (the actual message list the model saw this turn, passed as `{ assistant: reply, messages: [...context, reply] }`). Resets the consecutive overflow streak and always emits **1** `{ type: "turn", turn, reply, results }` event — even on a final text-only reply (`results` is `[]`). Replies cut off by `stopReason === "length"` receive error `ToolResultMessage` entries instead of executing possibly truncated arguments; calls to undeclared tools receive `Tool <name> not found` error results.
- **`session.remember(history: Messages, turn: number, rewrites?: Rewrite | Rewrite[]): Promise<Messages>`**: Runs an optional rewrite after a non-stopping turn with `phase: "remember"` and `turn` (accepts a single `Rewrite`, a `Rewrite[]` array run left to right, or the configured history policy). Wrapped by `run.remember` when set (for example, CLI `--bounded`). Reassign the returned array to `history`.
- **`session.recover(history: Messages, turn: number, rewrites?: Rewrite | Rewrite[]): Promise<Messages | undefined>`**: Called when `session.isOverflow(reply)` is `true`. Runs the optional rewrite (single `Rewrite`, array, or the configured history policy), wrapped by `run.remember` (so recovery can shrink history even for `none` under `--bounded`), with `phase: "remember"` and `overflow: true` (forcing `defineCompaction` triggers to fire). Returns the smaller `Messages` when `messageTokens(compacted) < messageTokens(history)` and consecutive overflow retries are `<= 2`; otherwise returns `undefined` so the caller exits with `reason: "context_overflow"`.

### Errors, Turns, and Events Contract

- **Errors**: `OutOfFuel` (CLI exit code `2`) and `run.signal` aborts propagate directly out of `ask`, `view`, `query`, `execute`, `remember`, and `recover`. Non-overflow provider errors (`stopReason === "error"`) throw from `piWorld`'s `llm()`; real context-window overflows are returned as an `AssistantMessage` so `session.isOverflow(reply)` can invoke `session.recover(...)`. Inside `defineCompaction`, rewrite errors other than `OutOfFuel` and aborts are recorded on a `compaction` event's `error` field and leave messages unchanged.
- **Turns and stop reasons**: Only `session.execute` commits a `turn` event; `session.query` and `session.recover` do not emit `turn` events. `Result.reason` is either `"completed"` (normal exit branch, which by default means the model stopped calling tools — not verified test success) or `"context_overflow"` (`session.recover` returned `undefined`).
- **Events**: `io` and session calls produce the typed `Event` union below (see [CLI, Events, and Logs](./cli-and-logs) for `events.jsonl` and `summary.json` details):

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

## `agent()` (Optional Shortcut and Compatibility Reference)

`agent()` remains available as an optional declarative shortcut that builds a `Program` with coding-agent defaults for all five loop roles. Pass an `AgentSpec` object, or a zero-argument factory `() => AgentSpec` to allocate fresh closure state per run (for explicit control flow, prefer `start()` above; see [Change the Loop](../changing-the-loop) for the migration table):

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

The five-role loop used internally by `agent()`, kept exported for compatibility. Runs until `stop` returns `true`, overflow recovery gives up, `OutOfFuel` is thrown, or `ctx.signal` aborts:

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
  context?: Messages; // populated during tool execution: what the model saw this turn
  task?: AgentMessage; // populated by `start()` / `agent()`: pinned by `bounded()`
  attempt?: { declared: boolean; fired: boolean }; // set internally by `bounded()`
  overflow?: boolean; // true when `recover` / overflow `remember` runs after a real model overflow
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

Re-exported message types from `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai`: `AgentMessage`, `AssistantMessage`, `Tool`, `ToolCall`, `ToolResultMessage`.

## `guard()`, `OutOfFuel`, `IOLog`, and `tally()`

`guard()` wraps a `World` with fuel metering for mediated calls, `IOLog` recording, prefix replay, and event emission:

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

- **Fuel scope**: Each `llm`, `tool`, `readFile`, or `script` call burns 1 unit of fuel (nested `io.tool` calls inside `script` each burn 1 additional unit; `emit` burns 0), throwing `OutOfFuel` when exhausted. `guard()` meters **mediated `io` calls**, not termination of arbitrary TypeScript code that makes no `io` calls.
- **Replay contract**: When `replay` is provided, as long as requests match finished entries in the log (ignoring `timestamp`), `guard()` returns recorded results without invoking the underlying `World` — so **replayed tool calls skip their real file and shell side effects on disk**. On the first mismatch or unfinished entry, replay stops and all later calls execute live against `world`.
- **`fuelLeft()`**: Returns remaining fuel clamped to `>= 0`.
- **`tally()`**: Returns `{ add: (e: Event) => void, stats }` accumulating the run statistics written to `summary.json` (see [CLI, Events, and Logs](./cli-and-logs)).

## `src/pi.ts` Host Builders

When embedding `agent-loop-dsl` in your own runner instead of `dslh`, import `piWorld` and `resolveModel` from `./src/pi`:

```ts
import { DEFAULT_RETRY, piWorld, resolveModel, withThinking, type PiWorldOptions } from "./src/pi";
```

- `resolveModel(spec: string, endpoint: () => EndpointConfig)`: Returns the model from `pi-ai`'s `builtinModels()` when `"provider/id"` is in the catalog. Otherwise it calls `endpoint()` and builds an OpenAI-compatible `"openai-compatible"` provider from that config's `baseUrl`, `contextWindow`, `maxTokens`, `reasoning`, `thinkingLevelMap` and `cost`. That provider authenticates via `OPENAI_API_KEY`.
- `endpointConfig(flags, env = process.env): EndpointConfig`: Reads the endpoint model's configuration from CLI flags and env vars. `ENDPOINT_SETTINGS` lists each setting's flag and variable. It throws when `OPENAI_BASE_URL`, `DSLH_MODEL_CONTEXT_WINDOW` or `DSLH_MODEL_MAX_TOKENS` is missing.
- `piWorld(o: PiWorldOptions): World`: Creates a `World` backed by `pi-coding-agent`'s four coding tools (`read`, `bash`, `edit`, `write`) rooted at `o.cwd`, `Models.completeSimple` with `retryAssistantCall` (`DEFAULT_RETRY = { enabled: true, maxRetries: 4, baseDelayMs: 2000 }`), optional per-request `timeoutMs`, and world-level `thinking` (`"off"` clears `reasoning`; any other level overrides per-request `options.reasoning`).
