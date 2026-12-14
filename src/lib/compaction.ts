/**
 * Compaction vocabulary. A compaction is a `Rewrite = (msgs, ctx) => msgs`; where it is placed decides whether it is
 * a projection (`view`) or destructive (`remember`). The helpers below are what the compaction steps are written in.
 */
import {
  convertToLlm, estimateTokens, findCutPoint, serializeConversation, type CutPointResult, type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  contentText, createAssistantMessageEventStream, getSystemMessageText, type AssistantMessage,
} from "@earendil-works/pi-ai";
import { estimateContextTokens, estimateMessageTokens, estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { isContextOverflow } from "../core/overflow";
import { OutOfFuel } from "../core/run";
import type { AgentMessage, Ctx, Messages, Rewrite } from "../core/types";
import { stampAfter, user } from "./msg";

/** Context size in tokens: pi's estimate, anchored on the provider-reported usage of the latest valid reply. */
export const tokens = (msgs: Messages): number => estimateContextTokens(convertToLlm(msgs)).tokens;

/** The messages alone, never anchored on provider usage (what `tokens` returns right after a compaction restamps). */
export const messageTokens = (msgs: Messages): number => convertToLlm(msgs).reduce((n, m) => n + estimateMessageTokens(m), 0);

/** What `tokens` sees beyond the messages: when anchored on a reply's usage, that usage also counts the system prompt,
 *  the tool declarations and the provider tokenizer's difference from the estimate. 0 when unanchored. */
export const overhead = (msgs: Messages): number => Math.max(0, tokens(msgs) - messageTokens(msgs));

/** Size of messages on their own with pi-coding-agent's per-message estimate (chars / 4, the scale of `findCutPoint`,
 *  `splitByTokens` and `keepLastTokens`); `messageTokens` uses pi-ai's chars / 3.5, the scale of `tokens`. */
export const estimate = (msgs: Messages): number => msgs.reduce((n, m) => n + estimateTokens(m), 0);

export type CompactionCondition = (history: Messages, ctx: Ctx) => boolean;

export function windowUsed(fraction: number): CompactionCondition {
  return (history, { window }) => tokens(history) > window * fraction;
}

export function remainingTokensBelow(reserve: number | ((window: number) => number)): CompactionCondition {
  return (history, { window }) => {
    const budget = typeof reserve === "number" ? reserve : reserve(window);
    return window - tokens(history) < budget;
  };
}

export interface CompactionSpec {
  name: string;
  when: CompactionCondition;
  rewrite: Rewrite;
}

export function defineCompaction({ name, when, rewrite }: CompactionSpec): Rewrite {
  return async (history, ctx) => {
    if (ctx.attempt) ctx.attempt.declared = true;
    const recovering = ctx.phase === "remember" && ctx.overflow;
    if (!recovering && !when(history, ctx)) return history;
    if (ctx.attempt) ctx.attempt.fired = true;

    const before = tokens(history);
    let messages = history;
    let error: string | undefined;
    try {
      messages = await rewrite(history, ctx);
    } catch (e) {
      if (e instanceof OutOfFuel || ctx.signal?.aborted) throw e;
      error = e instanceof Error ? e.message : String(e);
    }

    if (messages !== history || error !== undefined) {
      ctx.io.emit({
        type: "compaction", name, phase: ctx.phase ?? "remember", turn: ctx.turn,
        before, after: tokens(messages), next: messageTokens(messages) + overhead(history),
        window: ctx.window, msgsBefore: history.length, msgsAfter: messages.length,
        messages, error,
      });
    }
    return messages;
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

/** Output headroom for the model's reasoning when a summary is capped (see `SummaryCap`). */
export const REASONING_HEADROOM = 32_768;

/**
 * `maxTokens` caps a summary's visible text at that many tokens (pi's estimate: 3.5 chars per token), so a compaction
 * that keeps K tokens and adds one capped summary has |out| ≤ K + maxTokens (+ its fixed wrapper text).
 * Interaction with reasoning (thinking max): on OpenAI-compatible APIs reasoning and answer share `max_tokens`, so a cap
 * sent as-is could be eaten by reasoning and leave no summary. When the world reasons (reasoning model, thinking not
 * "off") the request therefore allows maxTokens + REASONING_HEADROOM output tokens (clamped to model.maxTokens), and the cap is enforced on the visible text: a longer answer is cut
 * (with a marker inside the budget), and an answer cut off by the output limit is kept if it has text. Unset: unchanged.
 */
export interface SummaryCap { maxTokens?: number }

interface SummaryRequest extends SummaryCap {
  purpose?: "plan" | "summary";
  system?: string;
}

/** Request options for a (possibly capped) summary: headroom only when the model reasons on these calls (a reasoning
 *  model and a world thinking level other than "off"), never above the model's own output limit. */
export function summaryOptions(ctx: Ctx, o: SummaryCap) {
  if (o.maxTokens === undefined) return {};
  const reasoning = ctx.io.model.reasoning && ctx.io.thinking !== undefined && ctx.io.thinking !== "off";
  const want = o.maxTokens + (reasoning ? REASONING_HEADROOM : 0);
  return { maxTokens: ctx.io.model.maxTokens > 0 ? Math.min(want, ctx.io.model.maxTokens) : want };
}

const CUT = "\n[summary truncated]";

/** A summary reply's text, held to `maxTokens` when set. */
export function summaryText(reply: AssistantMessage, what: string, o: SummaryCap = {}): string {
  if (o.maxTokens === undefined || reply.stopReason !== "length") {
    const text = answerText(reply, what);
    return o.maxTokens === undefined ? text : capText(text, o.maxTokens);
  }
  const text = contentText(reply.content).trim();
  if (!text) throw new Error(`${what} hit the output token limit before any text (reasoning used the budget)`);
  return capText(text, o.maxTokens);
}

/** Cut text so estimateTextTokens(result) ≤ maxTokens. */
export function capText(text: string, maxTokens: number): string {
  if (estimateTextTokens(text) <= maxTokens) return text;
  const chars = Math.max(0, Math.floor(maxTokens * 3.5) - CUT.length);
  return chars > 0 ? text.slice(0, chars) + CUT : text.slice(0, Math.floor(maxTokens * 3.5));
}

/** Out of band: the conversation is serialized into one prompt for a separate summarizer (no tools). */
export async function summarize(msgs: Messages, instructions: string, ctx: Ctx, o: SummaryRequest = {}): Promise<string> {
  const prompt = `<conversation>\n${serializeConversation(convertToLlm(msgs))}\n</conversation>\n\n${instructions}`;
  const reply = await ctx.io.llm({
    system: SUMMARIZER,
    messages: [user(prompt, msgs)],
    options: { cacheRetention: "none", ...summaryOptions(ctx, o) },
  }, ctx.signal, o.purpose ?? "summary");
  return summaryText(reply, "summary", o);
}

/** The request `askInContext` sends: the conversation plus the prompt, tools declared (the history has tool calls
 *  and the prompt cache should hit) but switched off. */
export const inContextRequest = (msgs: Messages, prompt: string, ctx: Ctx, system = ctx.system, o: SummaryCap = {}) =>
  ({ system, messages: [...msgs, user(prompt, msgs)], tools: ctx.tools.declare(ctx.io.tools), options: { toolChoice: "none" as const, ...summaryOptions(ctx, o) } });

/**
 * In context: the prompt is appended to the conversation itself (see `inContextRequest`). Falls back to the out-of-band
 * `summarize` (tool outputs truncated, no tools) when the context has overflowed (`ctx.overflow`, or this request
 * overflows) or when the model answers with tool calls only.
 */
export async function askInContext(msgs: Messages, prompt: string, ctx: Ctx, o: SummaryRequest = {}): Promise<string> {
  if (ctx.overflow) return summarize(msgs, prompt, ctx, o);
  const reply = await ctx.io.llm(inContextRequest(msgs, prompt, ctx, o.system, o), ctx.signal, o.purpose ?? "summary");
  if (isContextOverflow(reply, ctx.io)) return summarize(msgs, prompt, ctx, o);
  return summaryText(reply, "summary", o) || summarize(msgs, prompt, ctx, o);
}

/** A pi `StreamFn` that sends pi's own summarization requests (e.g. `compact()`) through io.llm, so they burn fuel,
 *  are recorded, and are logged like every other model call. pi passes no tools, so none are declared. */
export const summarizerStream = (ctx: Ctx): StreamFn => async (_model, context, options) => {
  const [first, ...rest] = context.messages;
  const reply = await ctx.io.llm({
    system: first?.role === "system" ? getSystemMessageText(first) : undefined,
    messages: first?.role === "system" ? rest : context.messages,
    options: { cacheRetention: options?.cacheRetention, reasoning: options?.reasoning },
  }, options?.signal, "summary");
  const stream = createAssistantMessageEventStream();
  if (reply.stopReason === "error" || reply.stopReason === "aborted") stream.push({ type: "error", reason: reply.stopReason, error: reply });
  else stream.push({ type: "done", reason: reply.stopReason as "stop", message: reply });
  stream.end(reply);
  return stream;
};
