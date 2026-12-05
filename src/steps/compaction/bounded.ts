import type { Ctx, Messages, Rewrite } from "../../core/types";
import { tokens } from "../../lib/compaction";
import { handoffMessage, textOf } from "../../lib/msg";

const NOTE = "bounded-note";

/** A deterministic fallback: given the pinned messages and the rest, return messages within `limit` tokens. */
export type Fallback = (pinned: Messages, rest: Messages, limit: number, ctx: Ctx) => Messages;

/**
 * Truncation with a bound by construction: [...pinned, note, ...the longest suffix of `rest`]. The suffix starts at a
 * message that is not a tool result, so no tool result loses its call. If not even the newest turn fits, that turn is
 * kept with its tool outputs cut to fit; if even that does not fit, [...pinned, note]. Measured with `tokens` itself, so the check that
 * picks the suffix is the bound. The note is stamped after every message, so no earlier reply's provider usage anchors
 * the estimate, and dropping messages only lowers it.
 */
export const keepNewest: Fallback = (pinned, rest, limit) => {
  const note = handoffMessage(NOTE, "[Earlier messages were dropped to keep the context within its bound.]", [...pinned, ...rest]);
  const head = [...pinned, note];
  let best: Messages | undefined;
  for (let i = rest.length - 1; i >= 0; i--) {
    if (rest[i]!.role === "toolResult") continue;
    const candidate = [...head, ...rest.slice(i)];
    if (tokens(candidate) > limit) break;
    best = candidate;
  }
  return best ?? newestTurnCut(head, rest, limit) ?? head;
};

const CUT = "\n[… output truncated to keep the context within its bound]";

/** When not even the newest turn fits (one huge tool output), keep that turn with its tool outputs cut to the largest
 *  equal character budget that fits (binary search, each candidate measured). Without this the model would lose the
 *  output entirely and likely re-run the same call. */
function newestTurnCut(head: Messages, rest: Messages, limit: number): Messages | undefined {
  const start = rest.findLastIndex((m) => m.role !== "toolResult");
  if (start < 0) return undefined;
  const turn = rest.slice(start);
  const cut = (chars: number): Messages => [...head, ...turn.map((m) => {
    if (m.role !== "toolResult") return m;
    const text = textOf(m);
    return text.length <= chars ? m : { ...m, content: [{ type: "text" as const, text: text.slice(0, chars) + CUT }] };
  })];
  if (tokens(cut(0)) > limit) return undefined;
  let lo = 0, hi = Math.max(0, ...turn.map((m) => textOf(m).length));
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (tokens(cut(mid)) <= limit) lo = mid; else hi = mid - 1;
  }
  return cut(lo);
}

/**
 * `bounded(r, { limit, fallback })`: run `r`; if it compacted (changed the messages, or the context overflowed) and the
 * result is over `limit` (a fraction of the window if ≤ 1, else tokens), replace the result by
 * `fallback(pinned, r's result without pinned)` and emit a `bounded-fallback` event.
 *
 * Proposition. Let pinned = the task (first user message of the input), and let tokens([...pinned, note]) ≤ limit
 * (note: the fallback's one-line marker). Then for ANY rewrite r (LLM summary, agent-written, adversarial, failing),
 * every compaction through bounded(r) returns messages with tokens(out) ≤ limit, measured by `tokens` (pi's estimate).
 * Proof: either r's result is already ≤ limit and is returned, or keepNewest's result is returned, which is
 * [...pinned, note] (≤ limit by assumption) or a candidate that passed `tokens(candidate) ≤ limit`. (The measure
 * matters: candidates are measured with the same `tokens` the bound is stated in, so no additivity is assumed.)
 * Conditions: it says nothing about turns where r does not fire (bounded never compacts on its own), about the
 * provider's real tokenizer (only pi's estimate), or about the quality of what is kept. If pinned is too large the
 * bound cannot hold: the fallback still returns [...pinned, note] and the event says `exceeded: true`.
 * A custom `fallback` must itself guarantee ≤ limit; bounded checks the result and reports `exceeded` if it does not.
 */
export function bounded(r: Rewrite, o: { limit: number; fallback?: Fallback; name?: string }): Rewrite {
  const fallback = o.fallback ?? keepNewest;
  return async (msgs, ctx) => {
    const out = await r(msgs, ctx);
    if (out === msgs && !ctx.overflow) return out;
    const limit = o.limit <= 1 ? o.limit * ctx.window : o.limit;
    const before = tokens(out);
    if (before <= limit) return out;
    const task = msgs.find((m) => m.role === "user");
    const pinned = task ? [task] : [];
    const rest = out.filter((m) => m !== task && !(m.role === "custom" && m.customType === NOTE));
    const fixed = fallback(pinned, rest, limit, ctx);
    const after = tokens(fixed);
    ctx.io.emit({
      type: "bounded-fallback", name: o.name ?? "bounded", phase: ctx.phase ?? "remember", turn: ctx.turn,
      before, after, limit, window: ctx.window, exceeded: after > limit, messages: fixed,
    });
    return fixed;
  };
}
