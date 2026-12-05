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

const FILE_TOOLS = new Set(["read", "edit", "write"]);
const SCRIPT_PATHS = /tools\.(read|edit|write)\(\s*\{[^}]*?["']?\bpath["']?\s*:\s*(["'`])([^"'`$]+)\2/g;

/** Files a tool call names, in order: the `path` of read/edit/write calls, and of the same calls written with a literal
 *  path inside a codemode script (`tools.read({ path: "a.py" })`); computed paths in scripts are not seen. */
export function fileOps(c: ToolCall): { tool: string; path: string }[] {
  if (FILE_TOOLS.has(c.name) && typeof c.arguments.path === "string") return [{ tool: c.name, path: c.arguments.path }];
  if (c.name === "codemode" && typeof c.arguments.code === "string")
    return [...c.arguments.code.matchAll(SCRIPT_PATHS)].map((m) => ({ tool: m[1]!, path: m[3]! }));
  return [];
}
