/** A scripted, offline IO: the agent makes `turns` tool calls with big outputs, then answers. */
import type { AgentMessage, AssistantMessage, IO, LLMRequest, ToolCall, ToolResultMessage } from "../src/core";
import { textOf } from "../src/lib/msg";
import { countTokens } from "../src/pi";

const META = /<conversation>|CONTEXT CHECKPOINT|create a detailed summary|generate the updated <state_snapshot>|Critically evaluate|numbered plan/;

export const assistant = (content: AssistantMessage["content"]): AssistantMessage => ({
  role: "assistant", content, api: "fake", provider: "fake", model: "fake", stopReason: content.some((c) => c.type === "toolCall") ? "toolUse" : "stop",
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  timestamp: Date.now(),
});

export const call = (id: string, name: string, args: ToolCall["arguments"]): ToolCall => ({ type: "toolCall", id, name, arguments: args });

export interface Fake extends IO { requests: LLMRequest[]; events: { event: string; data?: Record<string, unknown> }[]; agentTurns: number }

export function fakeIO(o: { window?: number; turns?: number; outputLines?: number; toolError?: boolean } = {}): Fake {
  const turns = o.turns ?? 6;
  const io: Fake = {
    requests: [], events: [], agentTurns: 0, window: o.window ?? 100_000, tokens: countTokens,
    log: (event, data) => io.events.push({ event, data }),
    async llm(req) {
      io.requests.push(req);
      const last = req.messages.at(-1);
      if (last && (last.role === "user") && META.test(textOf(last))) return assistant([{ type: "text", text: "<summary>SUMMARY of work so far</summary>" }]);
      const k = io.agentTurns++;
      return k < turns
        ? assistant([{ type: "text", text: `step ${k}` }, call(`c${k}`, k % 2 ? "read" : "bash", k % 2 ? { path: `f${k}.py` } : { command: `run ${k}` })])
        : assistant([{ type: "text", text: "All done." }]);
    },
    async tool(c): Promise<ToolResultMessage> {
      const lines = Array.from({ length: o.outputLines ?? 200 }, (_, i) => `${c.name} line ${i} ${"x".repeat(40)}`).join("\n");
      return { role: "toolResult", toolCallId: c.id, toolName: c.name, content: [{ type: "text", text: lines }], isError: !!o.toolError, timestamp: Date.now() } as ToolResultMessage;
    },
  };
  return io;
}

/** Strip timestamps to compare runs. */
export const plain = (ms: AgentMessage[]) => JSON.parse(JSON.stringify(ms, (k, v) => (k === "timestamp" ? undefined : v)));
