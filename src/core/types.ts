/** The whole DSL in types. Messages are pi's own AgentMessage / pi-ai types. */
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Model, SimpleStreamOptions, Tool, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import "@earendil-works/pi-coding-agent"; // adds compactionSummary / custom / … to AgentMessage

export type { AgentMessage, AssistantMessage, Tool, ToolCall, ToolResultMessage };
export type Messages = AgentMessage[];

/** Per-request model options (pi-ai SimpleStreamOptions). Summaries pass `toolChoice: "none"`. */
export type LLMOptions = Pick<SimpleStreamOptions, "toolChoice" | "maxTokens" | "reasoning" | "cacheRetention" | "temperature">;
/** `tools`: the tool declarations offered to the model (none when absent). */
export interface LLMRequest { system?: string; messages: Messages; tools?: Tool[]; options?: LLMOptions }

/** What a tool call runs against: the message that issued it and the context the model saw. `parent` is set for a
 *  call made from inside a codemode script (its codemode tool call id). */
export interface ToolContext { assistant: AssistantMessage; messages: Messages; parent?: string }

/** A tool result; nested (scripted) calls also carry the tool's `structuredContent`, which scripts receive. */
export type ToolResult = ToolResultMessage & { structuredContent?: unknown };

/** A world tool as the program sees it: its declaration plus how it may run. */
export type ToolInfo = Pick<AgentTool<any>, "name" | "description" | "parameters" | "outputSchema" | "executionMode">;

/** External operations that guard() can meter and record. */
export interface World {
  llm(req: LLMRequest, signal?: AbortSignal): Promise<AssistantMessage>;
  tool(call: ToolCall, ctx: ToolContext, signal?: AbortSignal): Promise<ToolResult>;
  /** Current contents of a file (Claude Code re-reads files after compacting); undefined if unreadable. */
  readFile(path: string, signal?: AbortSignal): Promise<string | undefined>;
  /** Descriptions only: the model behind `llm` and the tools behind `tool`. */
  model: Model<Api>;
  tools: readonly ToolInfo[];
  /** The reasoning level the world applies to every model call (unset: per request). */
  thinking?: string;
  /** Optional world-specific context overflow check (adapter boundary; defaults to pi-ai when omitted). */
  isOverflow?(reply: AssistantMessage): boolean;
}

export type Event =
  | { type: "llm"; req: LLMRequest; res: AssistantMessage; replayed: boolean }
  | { type: "tool"; call: ToolCall; res: ToolResult; replayed: boolean; parent?: string }
  | { type: "script"; call: ToolCall; res: ToolResultMessage; replayed: boolean }
  | { type: "read"; path: string; res: string | undefined; replayed: boolean }
  | { type: "turn"; turn: number; reply: AssistantMessage; results: ToolResultMessage[] }
  /** before/after: `tokens` (before is usually anchored on provider usage, after usually not); next: messageTokens(after)
   *  + overhead(before), the size the next turn will measure, in the same terms as `bounded` and the contracts. */
  | { type: "compaction"; name: string; phase: Phase; turn: number; before: number; after: number; next: number; window: number;
      msgsBefore: number; msgsAfter: number; messages: Messages; error?: string }
  /** A compaction broke a contract (see `defineCompaction`); reported, never enforced. before/after: messageTokens;
   *  overhead: what the provider usage adds beyond the messages; `trigger` is null without a token trigger. */
  | { type: "compaction-violation"; name: string; phase: Phase; turn: number; kind: "no-shrink" | "thrash";
      before: number; after: number; overhead: number; trigger: number | null; margin: number; window: number }
  /** `bounded` replaced a compaction's result by its fallback. before/after: messageTokens + overhead (see `bounded`).
   *  `exceeded`: even the pinned messages are over the limit. */
  | { type: "bounded-fallback"; name: string; phase: Phase; turn: number; before: number; after: number; overhead: number;
      limit: number; window: number; exceeded: boolean; messages: Messages };

/** The world as a program sees it: guarded by fuel and record/replay, plus a typed event sink. */
export interface IO extends World {
  emit(e: Event): void;
  /** Run a tool implemented by the program (a codemode script) as one recorded step: its nested io calls are recorded
   *  as usual, and its result is recorded too, so a replay returns exactly the result the model saw. */
  script(call: ToolCall, run: () => Promise<ToolResultMessage>): Promise<ToolResultMessage>;
}

export type Phase = "init" | "view" | "remember";

/** Everything a role gets besides its data. */
export interface Ctx {
  io: IO;
  system: string;
  /** How tools are offered to the model (direct, codemode, …). */
  tools: Toolset;
  /** Context window that compaction triggers measure against (agent config / --window). */
  window: number;
  turn: number;
  phase?: Phase;
  /** What the model saw this turn (set for `act`). */
  context?: Messages;
  /** The run's task message (pinned by `bounded`, even after a compaction replaced it in the history). */
  task?: AgentMessage;
  /** Set by `bounded` around its rewrite: a `defineCompaction` inside marks `declared` when it runs and `fired` when
   *  its trigger holds. */
  attempt?: { declared: boolean; fired: boolean };
  /** The last request overflowed the real context window: compactions fire regardless of `when`. */
  overflow?: boolean;
  signal?: AbortSignal;
}

/** A context rewrite. In `view` it is a projection (the transcript is untouched); in `remember` it is destructive. */
export type Rewrite = (msgs: Messages, ctx: Ctx) => Messages | Promise<Messages>;
export type Think = (context: Messages, ctx: Ctx) => Promise<AssistantMessage>;
export type Act = (reply: AssistantMessage, ctx: Ctx) => Promise<ToolResultMessage[]>;
export interface TurnInfo { reply: AssistantMessage; results: ToolResultMessage[]; messages: Messages; turn: number }
export type Stop = (t: TurnInfo) => boolean;

/** A tool the program implements itself (e.g. `codemode`); it reaches the world only through `ctx.io`. */
export type LocalTool = (call: ToolCall, reply: AssistantMessage, ctx: Ctx) => Promise<ToolResultMessage>;

/** Tool exposure: which declarations the model gets, and which of its tool calls the program runs itself. */
export interface Toolset {
  name: string;
  declare(world: readonly ToolInfo[]): Tool[];
  local?: Record<string, LocalTool>;
  /** What the system prompt should add about these tools (pi: the tool's prompt snippet and guidelines). */
  guidelines?: string;
}

export interface Result { messages: Messages; turns: number; reason: "completed" | "context_overflow" }
export interface Run {
  io: IO; window?: number; tools?: Toolset; signal?: AbortSignal;
  /** Wraps the style's whole `remember` step (e.g. `--bounded`: `(r) => bounded(r, { limit })`). */
  remember?: (r: Rewrite) => Rewrite;
}
/** A whole agent: runs under the core's fuel and record/replay, and can call other programs with the same `run`. */
export type Program = (task: string, run: Run) => Promise<Result>;
