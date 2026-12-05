/** A scripted, offline world: the agent makes `turns` tool calls with big outputs, then answers. */
import type { Api, Model } from "@earendil-works/pi-ai";
import { guard, type IOLog } from "../src/core/run";
import type { AgentMessage, AssistantMessage, Event, LLMRequest, Program, ToolCall, ToolResultMessage, World } from "../src/core/types";
import { user } from "../src/lib/msg";
import { tokens } from "../src/lib/compaction";

export const assistant = (content: AssistantMessage["content"], extra: Partial<AssistantMessage> = {}): AssistantMessage => ({
  role: "assistant", content, api: "fake", provider: "fake", model: "fake",
  stopReason: content.some((c) => c.type === "toolCall") ? "toolUse" : "stop",
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  timestamp: Date.now(), ...extra,
});

export const call = (id: string, name: string, args: ToolCall["arguments"]): ToolCall => ({ type: "toolCall", id, name, arguments: args });

export const result = (c: ToolCall, text: string, isError = false): ToolResultMessage =>
  ({ role: "toolResult", toolCallId: c.id, toolName: c.name, content: [{ type: "text", text }], isError, timestamp: Date.now() });

export const MODEL: Model<Api> = {
  id: "fake", name: "fake", api: "fake", provider: "fake", baseUrl: "", input: ["text"], reasoning: false,
  contextWindow: 1_000_000, maxTokens: 32_000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

/** Summaries and plans are requested with tools off; the fake answers those with a summary. */
export const isSummaryRequest = (r: LLMRequest) => !r.tools || r.options?.toolChoice === "none";

export interface Fake extends World { requests: LLMRequest[]; toolCalls: ToolCall[]; agentTurns: number }

export interface FakeOptions {
  turns?: number; outputLines?: number; toolError?: boolean;
  /** Replace the k-th agent reply (0-based). */
  override?: (k: number) => AssistantMessage | undefined;
  tools?: World["tools"];
  toolDelayMs?: number;
  /** Answer any request first (return undefined to fall through). */
  respond?: (req: LLMRequest) => AssistantMessage | undefined;
  /** Report provider usage like a real model (usage.totalTokens = request estimate + output). */
  usage?: boolean;
}

export function fakeWorld(o: FakeOptions = {}): Fake {
  const turns = o.turns ?? 6;
  function answer(req: LLMRequest): AssistantMessage {
    const forced = o.respond?.(req);
    if (forced) return forced;
    if (isSummaryRequest(req)) return assistant([{ type: "text", text: "<summary>SUMMARY of work so far</summary>" }]);
    const k = w.agentTurns++;
    const overridden = o.override?.(k);
    if (overridden) return overridden;
    return k < turns
      ? assistant([{ type: "text", text: `step ${k}` }, call(`c${k}`, k % 2 ? "read" : "bash", k % 2 ? { path: `f${k}.py` } : { command: `run ${k}` })])
      : assistant([{ type: "text", text: "All done." }]);
  }
  const w: Fake = {
    requests: [], toolCalls: [], agentTurns: 0, model: MODEL,
    tools: o.tools ?? [{ name: "bash" }, { name: "read" }, { name: "edit" }, { name: "write" }],
    async llm(req) {
      w.requests.push(req);
      const reply = answer(req);
      if (!o.usage || reply.stopReason === "error") return reply;
      const input = tokens(req.messages) + 1500, output = 50; // + system prompt and tool schemas
      return { ...reply, usage: { ...reply.usage, input, output, totalTokens: input + output } };
    },
    async tool(c) {
      w.toolCalls.push(c);
      if (o.toolDelayMs) await Bun.sleep(o.toolDelayMs);
      const lines = Array.from({ length: o.outputLines ?? 200 }, (_, i) => `${c.name} line ${i} ${"x".repeat(40)}`).join("\n");
      return result(c, lines, !!o.toolError);
    },
    async readFile(path) { return `contents of ${path}`; },
  };
  return w;
}

/** A fake world behind the real guard, with its events collected. */
export function fakeIO(o: FakeOptions & { fuel?: number; record?: IOLog; replay?: IOLog; world?: World } = {}) {
  const world = (o.world ?? fakeWorld(o)) as Fake;
  const events: Event[] = [];
  const io = guard(world, { fuel: o.fuel ?? 500, record: o.record, replay: o.replay, emit: (e) => events.push(e) });
  return { io, world, events, compactions: () => events.filter((e) => e.type === "compaction") };
}

export const run = (p: Program, task: string, io: ReturnType<typeof fakeIO>["io"], window = 100_000) => p(task, { io, window });

/** A transcript of n tool turns with ~3k-token outputs. */
export async function history(n: number): Promise<AgentMessage[]> {
  const w = fakeWorld();
  const msgs: AgentMessage[] = [user("fix the bug")];
  for (let k = 0; k < n; k++) {
    const c = call(`c${k}`, "read", { path: `f${k}.py` });
    const a = assistant([{ type: "text", text: `step ${k}` }, c]);
    msgs.push(a, await w.tool(c, { assistant: a, messages: msgs }));
  }
  return msgs;
}

/** Strip timestamps to compare runs. */
export const plain = (x: unknown) => JSON.parse(JSON.stringify(x, (k, v) => (k === "timestamp" ? undefined : v)));
