/** The whole DSL in types. Messages are pi's own AgentMessage / pi-ai types (type-only imports). */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";

export type { AgentMessage, AssistantMessage, ToolCall, ToolResultMessage };

export interface State {
  system: string;            // system prompt
  messages: AgentMessage[];  // persistent transcript (destructive compaction rewrites this)
  context: AgentMessage[];   // what the model sees this turn (view-time projection writes this)
  fresh: AgentMessage[];     // produced this turn, not yet remembered
  mem: Record<string, unknown>;
  turn: number;
  done: boolean;
  reason?: string;
}

export interface LLMRequest { system?: string; messages: AgentMessage[]; tools?: boolean }

/** The only door to the world. Every llm/tool call burns fuel and is recordable. */
export interface IO {
  llm(req: LLMRequest): Promise<AssistantMessage>;
  tool(call: ToolCall): Promise<ToolResultMessage>;
  tokens(msgs: AgentMessage[]): number;
  window: number;
  log(event: string, data?: Record<string, unknown>): void;
}

/** Everything — a compaction, a turn, the whole agent — is a Step. */
export type Step = (s: State, io: IO) => Promise<State>;
export type Cond = (s: State, io: IO) => boolean;

/** The five roles of a turn, each a Step. */
export interface Roles { init?: Step; view: Step; think: Step; act: Step; remember: Step; next: Step }
