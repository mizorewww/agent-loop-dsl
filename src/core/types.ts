/** The whole DSL in types. Messages are pi's own AgentMessage / pi-ai types. */
import type { AgentMessage, ToolExecutionMode } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Model, SimpleStreamOptions, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import "@earendil-works/pi-coding-agent"; // adds compactionSummary / custom / … to AgentMessage

export type { AgentMessage, AssistantMessage, ToolCall, ToolResultMessage };
export type Messages = AgentMessage[];

/** Per-request model options (pi-ai SimpleStreamOptions). Summaries pass `toolChoice: "none"`. */
export type LLMOptions = Pick<SimpleStreamOptions, "toolChoice" | "maxTokens" | "reasoning" | "cacheRetention" | "temperature">;
export interface LLMRequest { system?: string; messages: Messages; tools?: boolean; options?: LLMOptions }

/** What a tool call runs against: the message that issued it and the context the model saw. */
export interface ToolContext { assistant: AssistantMessage; messages: Messages }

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

export type Event =
  | { type: "llm"; req: LLMRequest; res: AssistantMessage; replayed: boolean }
  | { type: "tool"; call: ToolCall; res: ToolResultMessage; replayed: boolean }
  | { type: "read"; path: string; res: string | undefined; replayed: boolean }
  | { type: "turn"; turn: number; reply: AssistantMessage; results: ToolResultMessage[] }
  | { type: "compaction"; name: string; phase: Phase; turn: number; before: number; after: number;
      msgsBefore: number; msgsAfter: number; messages: Messages; error?: string };

/** The world as a program sees it: guarded by fuel and record/replay, plus a typed event sink. */
export interface IO extends World { emit(e: Event): void }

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

/** A context rewrite. In `view` it is a projection (the transcript is untouched); in `remember` it is destructive. */
export type Rewrite = (msgs: Messages, ctx: Ctx) => Messages | Promise<Messages>;
export type Think = (context: Messages, ctx: Ctx) => Promise<AssistantMessage>;
export type Act = (reply: AssistantMessage, ctx: Ctx) => Promise<ToolResultMessage[]>;
export interface TurnInfo { reply: AssistantMessage; results: ToolResultMessage[]; messages: Messages; turn: number }
export type Stop = (t: TurnInfo) => boolean;

export interface Result { messages: Messages; turns: number; reason: "completed" | "context_overflow" }
export interface Run { io: IO; window?: number; signal?: AbortSignal }
/** A whole agent: runs under the core's fuel and record/replay, and can call other programs with the same `run`. */
export type Program = (task: string, run: Run) => Promise<Result>;
