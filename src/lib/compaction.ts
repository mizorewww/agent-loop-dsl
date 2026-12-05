/**
 * Compaction vocabulary. A compaction is a `Rewrite = (msgs, ctx) => msgs`; where it is placed decides whether it is
 * a projection (`view`) or destructive (`remember`). The helpers below are what the compaction steps are written in.
 */
import {
  convertToLlm, findCutPoint, serializeConversation, type CutPointResult, type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { contentText, createAssistantMessageEventStream, getSystemMessageText, type AssistantMessage } from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { OutOfFuel } from "../core/run";
import type { AgentMessage, Ctx, Messages, Rewrite } from "../core/types";
import { user } from "./msg";

/** Context size in tokens: pi's estimate, anchored on the provider-reported usage of the latest valid reply. */
export const tokens = (msgs: Messages): number => estimateContextTokens(convertToLlm(msgs)).tokens;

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
    budget -= tokens([m]);
    if (budget < 0) break;
    kept.unshift(m);
  }
  return kept;
}

/** Same message with its content replaced (projection helper). */
export const mask = <M extends AgentMessage>(m: M, text: string): M => ({ ...m, content: [{ type: "text", text }] });

/** Inner text of the last complete `<tag>…</tag>` block, if any. */
export function extractXmlTag(text: string, tag: string): string | undefined {
  return [...text.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].at(-1)?.[1]?.trim();
}

function answerText(reply: AssistantMessage, what: string): string {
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

/**
 * In context: the prompt is appended to the conversation itself, with the agent's system prompt and tool list so the
 * provider's prompt cache still hits, but tool calls are switched off (`toolChoice: "none"`). Falls back to
 * `summarize` if the model answers with tool calls anyway.
 */
export async function askInContext(msgs: Messages, prompt: string, ctx: Ctx, o: { system?: string } = {}): Promise<string> {
  const reply = await ctx.io.llm({
    system: o.system ?? ctx.system, messages: [...msgs, user(prompt, msgs)], tools: true, options: { toolChoice: "none" },
  }, ctx.signal);
  const text = answerText(reply, "summary");
  return text || summarize(msgs, prompt, ctx);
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
