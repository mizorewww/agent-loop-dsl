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
const SCRIPT_CALL = /tools\.(read|edit|write)\(/g;
const PATH_ARG = /["']?\bpath["']?\s*:\s*(["'`])([^"'`$]+)\1/;

/** The argument text of a call whose "(" ends at `start`: up to the matching ")" (quotes and brackets tracked). */
function callArgs(code: string, start: number): string {
  let depth = 1, quote = "";
  for (let i = start; i < code.length; i++) {
    const ch = code[i]!;
    if (quote) { if (ch === "\\") i++; else if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch) && --depth === 0) return code.slice(start, i);
  }
  return code.slice(start);
}

/** Files a tool call names, in order: the `path` of read/edit/write calls, and of the same calls written with a literal
 *  `path` anywhere in their arguments inside a codemode script (`tools.edit({ edits: [...], path: "a.py" })`);
 *  computed paths in scripts are not seen. */
export function fileOps(c: ToolCall): { tool: string; path: string }[] {
  if (FILE_TOOLS.has(c.name) && typeof c.arguments.path === "string") return [{ tool: c.name, path: c.arguments.path }];
  if (c.name === "codemode" && typeof c.arguments.code === "string") {
    const code = c.arguments.code;
    return [...code.matchAll(SCRIPT_CALL)].flatMap((m) => {
      const path = PATH_ARG.exec(callArgs(code, m.index! + m[0].length))?.[2];
      return path ? [{ tool: m[1]!, path }] : [];
    });
  }
  return [];
}
