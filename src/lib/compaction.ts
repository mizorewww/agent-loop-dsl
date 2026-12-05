/**
 * Compaction vocabulary. A compaction is a `Rewrite = (msgs, ctx) => msgs`; where it is placed decides whether it is
 * a projection (`view`) or destructive (`remember`). The helpers below are what the compaction steps are written in.
 */
import {
  convertToLlm, estimateTokens, findCutPoint, serializeConversation, type CutPointResult, type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  contentText, createAssistantMessageEventStream, getSystemMessageText, isContextOverflow, type AssistantMessage,
} from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { OutOfFuel } from "../core/run";
import type { AgentMessage, Ctx, Messages, Rewrite } from "../core/types";
import { stampAfter, user } from "./msg";

/** Context size in tokens: pi's estimate, anchored on the provider-reported usage of the latest valid reply. */
export const tokens = (msgs: Messages): number => estimateContextTokens(convertToLlm(msgs)).tokens;

/** Size of messages on their own (pi's per-message estimate; never anchored on a reply's whole-request usage). */
export const estimate = (msgs: Messages): number => msgs.reduce((n, m) => n + estimateTokens(m), 0);

/** Trigger: the messages take more than `fraction` of the context window. */
export const overWindow = (fraction: number) => (msgs: Messages, ctx: Ctx) => tokens(msgs) > fraction * ctx.window;

/** Name a rewrite, give it a trigger, and log a `compaction` event whenever it changes the messages.
 *  A failed compaction is logged and leaves the messages as they were (fuel and aborts still propagate). */
export function defineCompaction(c: { name: string; when: (msgs: Messages, ctx: Ctx) => boolean; rewrite: Rewrite }): Rewrite {
  return async (msgs, ctx) => {
    if (!(ctx.overflow && ctx.phase === "remember") && !c.when(msgs, ctx)) return msgs;
    const log = (out: Messages, error?: string) => ctx.io.emit({
      type: "compaction", name: c.name, phase: ctx.phase ?? "remember", turn: ctx.turn, before: tokens(msgs),
      after: tokens(out), msgsBefore: msgs.length, msgsAfter: out.length, messages: out, ...(error ? { error } : {}),
    });
    try {
      const out = await c.rewrite(msgs, ctx);
      if (out !== msgs) log(out);
      return out;
    } catch (e) {
      if (e instanceof OutOfFuel || ctx.signal?.aborted) throw e;
      log(msgs, e instanceof Error ? e.message : String(e));
      return msgs;
    }
  };
}

/** pi's cut point over a plain message list (never cuts between a tool call and its results). */
export function cutPoint(msgs: Messages, keepRecentTokens: number): CutPointResult & { entries: SessionEntry[] } {
  const entries = msgs.map((message, i): SessionEntry =>
    ({ type: "message", id: `m${i}`, parentId: i ? `m${i - 1}` : null, timestamp: "", message }));
  return { ...findCutPoint(entries, 0, entries.length, keepRecentTokens), entries };
}

/** [older, recent]: `recent` is the newest ~keepRecentTokens, starting at a valid cut point. */
export function splitByTokens(msgs: Messages, keepRecentTokens: number): [Messages, Messages] {
  const i = cutPoint(msgs, keepRecentTokens).firstKeptEntryIndex;
  return [msgs.slice(0, i), msgs.slice(i)];
}

/** The newest messages that fit in `budget` tokens, in their original order. */
export function keepLastTokens(msgs: Messages, budget: number): Messages {
  const kept: Messages = [];
  for (const m of msgs.toReversed()) {
    budget -= estimateTokens(m);
    if (budget < 0) break;
    kept.unshift(m);
  }
  return kept;
}

/** Same message with its content replaced. It is restamped after `msgs`, so a later reply's usage (which measured
 *  the unmasked prefix) no longer anchors the token estimate. */
export const mask = <M extends AgentMessage>(m: M, text: string, msgs: Messages): M =>
  ({ ...m, content: [{ type: "text", text }], timestamp: stampAfter(msgs) });

/** Inner text of the last complete `<tag>…</tag>` block, if any. */
export function extractXmlTag(text: string, tag: string): string | undefined {
  return [...text.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].at(-1)?.[1]?.trim();
}

export function answerText(reply: AssistantMessage, what: string): string {
  if (reply.stopReason === "error" || reply.stopReason === "aborted") throw new Error(`${what} failed: ${reply.errorMessage ?? reply.stopReason}`);
  if (reply.stopReason === "length") throw new Error(`${what} hit the output token limit`);
  return contentText(reply.content).trim();
}

const SUMMARIZER = "You are a context summarization assistant. Do NOT continue the conversation. ONLY output the summary.";

/** Out of band: the conversation is serialized into one prompt for a separate summarizer (no tools). */
export async function summarize(msgs: Messages, instructions: string, ctx: Ctx): Promise<string> {
  const prompt = `<conversation>\n${serializeConversation(convertToLlm(msgs))}\n</conversation>\n\n${instructions}`;
  const reply = await ctx.io.llm({ system: SUMMARIZER, messages: [user(prompt, msgs)], options: { cacheRetention: "none" } }, ctx.signal);
  return answerText(reply, "summary");
}

/** The request `askInContext` sends: the conversation plus the prompt, tools declared (the history has tool calls
 *  and the prompt cache should hit) but switched off. */
export const inContextRequest = (msgs: Messages, prompt: string, ctx: Ctx, system = ctx.system) =>
  ({ system, messages: [...msgs, user(prompt, msgs)], tools: ctx.tools.declare(ctx.io.tools), options: { toolChoice: "none" as const } });

/**
 * In context: the prompt is appended to the conversation itself (see `inContextRequest`). Falls back to the out-of-band
 * `summarize` (tool outputs truncated, no tools) when the context has overflowed (`ctx.overflow`, or this request
 * overflows) or when the model answers with tool calls only.
 */
export async function askInContext(msgs: Messages, prompt: string, ctx: Ctx, o: { system?: string } = {}): Promise<string> {
  if (ctx.overflow) return summarize(msgs, prompt, ctx);
  const reply = await ctx.io.llm(inContextRequest(msgs, prompt, ctx, o.system), ctx.signal);
  if (isContextOverflow(reply, ctx.io.model.contextWindow)) return summarize(msgs, prompt, ctx);
  return answerText(reply, "summary") || summarize(msgs, prompt, ctx);
}

/** A pi `StreamFn` that sends pi's own summarization requests (e.g. `compact()`) through io.llm, so they burn fuel,
 *  are recorded, and are logged like every other model call. pi passes no tools, so none are declared. */
export const summarizerStream = (ctx: Ctx): StreamFn => async (_model, context, options) => {
  const [first, ...rest] = context.messages;
  const reply = await ctx.io.llm({
    system: first?.role === "system" ? getSystemMessageText(first) : undefined,
    messages: first?.role === "system" ? rest : context.messages,
    options: { cacheRetention: options?.cacheRetention, reasoning: options?.reasoning },
  }, options?.signal);
  const stream = createAssistantMessageEventStream();
  if (reply.stopReason === "error" || reply.stopReason === "aborted") stream.push({ type: "error", reason: reply.stopReason, error: reply });
  else stream.push({ type: "done", reason: reply.stopReason as "stop", message: reply });
  stream.end(reply);
  return stream;
};
