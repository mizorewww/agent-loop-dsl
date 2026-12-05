/** Small helpers over pi's AgentMessage. */
import { contentText, getSystemMessageText } from "@earendil-works/pi-ai";
import type { AgentMessage, AssistantMessage, Messages, ToolCall } from "../core/types";

/**
 * Timestamp for a message the program inserts after `msgs`. Deterministic (not Date.now()), so pi's
 * usage-anchored token estimate, and therefore every compaction trigger, is the same in a replay.
 */
export const stampAfter = (msgs: Messages) => msgs.reduce((t, m) => Math.max(t, m.timestamp), 0) + 1;

export const user = (text: string, after: Messages = []): AgentMessage =>
  ({ role: "user", content: text, timestamp: stampAfter(after) });

/** A message the program writes into the transcript (summary, re-read file, nudge). pi renders it as a user message. */
export const handoffMessage = (kind: string, text: string, after: Messages): AgentMessage =>
  ({ role: "custom", customType: kind, content: text, display: true, timestamp: stampAfter(after) });

/** Visible text of a message (tool calls and thinking are not text). */
export function textOf(m: AgentMessage): string {
  if (m.role === "compactionSummary" || m.role === "branchSummary") return m.summary;
  if (m.role === "bashExecution") return m.output;
  if (m.role === "system") return getSystemMessageText(m);
  return contentText(m.content);
}

export const isAssistant = (m?: AgentMessage): m is AssistantMessage => m?.role === "assistant";

export const toolCalls = (m?: AgentMessage): ToolCall[] =>
  isAssistant(m) ? m.content.filter((c): c is ToolCall => c.type === "toolCall") : [];
