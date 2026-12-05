/**
 * The ONLY file that touches pi-sdk at runtime. Everything else imports pi types only.
 *   - model calls:        pi-ai openai-completions `streamSimple` + `normalizeContext`
 *   - tools:              pi-coding-agent `createCodingTools` (read/bash/edit/write), run by pi-agent-core `runToolCall`
 *   - token estimates:    pi-coding-agent `estimateTokens`
 *   - compaction helpers: pi-coding-agent `findCutPoint`, `generateSummary`, `serializeConversation`, `convertToLlm`
 */
import { runToolCall, type AgentTool } from "@earendil-works/pi-agent-core";
import {
  createAssistantMessageEventStream, normalizeContext,
  type AssistantMessage, type Model, type ToolCall, type ToolResultMessage,
} from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import {
  convertToLlm, createCodingTools, estimateTokens, findCutPoint, generateSummary, serializeConversation,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { AgentMessage, IO } from "./core";

// ───────────── pure helpers used by steps ─────────────

export const countTokens = (msgs: AgentMessage[]) => msgs.reduce((n, m) => n + estimateTokens(m), 0);

/** pi's text serialization of a conversation (what its summarizer reads). */
export const serialize = (msgs: AgentMessage[]) => serializeConversation(convertToLlm(msgs));

/** pi's custom message for a compaction summary; `convertToLlm` renders it with pi's prefix/suffix. */
export const summaryMessage = (summary: string, tokensBefore: number): Extract<AgentMessage, { role: "compactionSummary" }> =>
  ({ role: "compactionSummary", summary, tokensBefore, timestamp: Date.now() });

/** pi's `findCutPoint` over a plain message list: index of the first message to keep. */
export function piCutPoint(msgs: AgentMessage[], keepRecentTokens: number): number {
  const entries = msgs.map((message, i): SessionEntry =>
    ({ type: "message", id: `m${i}`, parentId: i ? `m${i - 1}` : null, timestamp: "", message }));
  return findCutPoint(entries, 0, entries.length, keepRecentTokens).firstKeptEntryIndex;
}

/** pi's `generateSummary` (its prompts, update-vs-initial logic), with the model call routed through `io.llm`. */
export function piSummary(io: IO, msgs: AgentMessage[], previous?: string): Promise<string> {
  const streamFn = async (_m: Model<any>, ctx: { messages: AgentMessage[] }) => {
    const message = await io.llm({ messages: ctx.messages, tools: false });
    const out = createAssistantMessageEventStream();
    out.push({ type: "done", reason: "stop", message });
    out.end(message);
    return out;
  };
  const stub = { reasoning: false } as Model<any>; // only read for thinking options; the call goes through io
  return generateSummary(msgs, stub, undefined, undefined, undefined, undefined, undefined, previous, undefined, streamFn as any);
}

// ───────────── the IO adapter ─────────────

export interface PiIOOptions {
  model: string; baseUrl: string; apiKey: string; cwd: string; window: number;
  log?: IO["log"]; maxTokens?: number;
}

export function makeModel(o: Pick<PiIOOptions, "model" | "baseUrl" | "maxTokens">): Model<"openai-completions"> {
  return {
    id: o.model, name: o.model, api: "openai-completions", provider: "ollama", baseUrl: o.baseUrl,
    input: ["text"], reasoning: false, contextWindow: 1_048_576, maxTokens: o.maxTokens ?? 32_768,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

export function piIO(o: PiIOOptions): IO {
  const model = makeModel(o);
  const tools: AgentTool<any>[] = createCodingTools(o.cwd);
  const log = o.log ?? (() => {});

  async function llm(req: Parameters<IO["llm"]>[0]): Promise<AssistantMessage> {
    const context = normalizeContext({
      systemPrompt: req.system, messages: convertToLlm(req.messages), tools: req.tools ? tools : undefined,
    });
    for (let attempt = 1; ; attempt++) {
      const t0 = performance.now();
      const msg = await streamSimple(model, context, { apiKey: o.apiKey, maxRetries: 2 }).result();
      const u = msg.usage;
      log("llm", {
        model: o.model, ms: Math.round(performance.now() - t0), stop: msg.stopReason, attempt,
        in: u.input, out: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite,
        estIn: countTokens(req.messages), calls: msg.content.filter((c) => c.type === "toolCall").length,
        ...(msg.errorMessage ? { error: msg.errorMessage.slice(0, 300) } : {}),
      });
      if (msg.stopReason !== "error" && msg.stopReason !== "aborted") return msg;
      if (attempt >= 4) throw new Error(`model error: ${msg.errorMessage}`);
      await Bun.sleep(2000 * attempt);
    }
  }

  async function tool(call: ToolCall): Promise<ToolResultMessage> {
    const assistantMessage = { role: "assistant", content: [call] } as unknown as AssistantMessage; // only seen by hooks
    const r = await runToolCall(call, { tools, assistantMessage, context: { messages: [], tools } });
    log("tool", { name: call.name, ms: r.durationMs ?? 0, error: r.isError });
    return {
      role: "toolResult", toolCallId: call.id, toolName: call.name, content: r.result.content ?? [],
      details: r.result.details, isError: r.isError, timestamp: Date.now(),
    } as ToolResultMessage;
  }

  return { llm, tool, tokens: countTokens, window: o.window, log };
}
