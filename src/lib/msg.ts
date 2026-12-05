/** Tiny helpers over pi's AgentMessage. */
import type { AgentMessage, AssistantMessage, ToolCall } from "../core";

export const user = (text: string): AgentMessage => ({ role: "user", content: text, timestamp: Date.now() });

export function textOf(m: AgentMessage): string {
  if (m.role === "compactionSummary") return m.summary;
  if (!("content" in m)) return "";
  const c = m.content;
  if (typeof c === "string") return c;
  return c.map((b) => (b.type === "text" ? b.text : b.type === "toolCall" ? `${b.name}(${JSON.stringify(b.arguments)})` : "")).join("");
}

export const isAssistant = (m?: AgentMessage): m is AssistantMessage => m?.role === "assistant";

export const lastAssistant = (ms: AgentMessage[]): AssistantMessage | undefined => ms.findLast(isAssistant);

export const toolCalls = (m?: AgentMessage): ToolCall[] =>
  isAssistant(m) ? m.content.filter((c): c is ToolCall => c.type === "toolCall") : [];

/** Move a cut index back so it never separates a tool result from the call that produced it. */
export function safeCut(ms: AgentMessage[], i: number): number {
  while (i > 0 && i < ms.length && ms[i]!.role === "toolResult") i--;
  return i;
}
