import type { Ctx, Messages, Rewrite } from "../../core/types";
import { OutOfFuel } from "../../core/run";
import { messageTokens, overhead, tokens } from "../../lib/compaction";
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
  let lo = 0, hi = Math.max(0, ...turn.filter((m) => m.role === "toolResult").map((m) => textOf(m).length));
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (tokens(cut(mid)) <= limit) lo = mid; else hi = mid - 1;
  }
  return cut(lo);
}

/** After compaction, keep its result if it fits. Otherwise take the newest turns from the original history. */
export function bounded(r: Rewrite, o: {
  limit: number;
  fallback?: Fallback;
  name?: string;
  /** Check even an unchanged view, e.g. one large result before a count-based mask fires. */
  check?: "on-compaction" | "always";
}): Rewrite {
  const fallback = o.fallback ?? keepNewest;
  return async (msgs, ctx) => {
    const attempt = { declared: false, fired: false };
    let out: Messages, threw = false;
    try {
      out = await r(msgs, { ...ctx, attempt });
    } catch (e) {
      if (e instanceof OutOfFuel || ctx.signal?.aborted) throw e;
      out = msgs; threw = true;
    }
    const changedRaw = out !== msgs && !attempt.declared;
    const shouldCheck = o.check === "always" || attempt.fired || threw || ctx.overflow || changedRaw;
    if (!shouldCheck) return out;
    const limit = o.limit <= 1 ? o.limit * ctx.window : o.limit;
    const extra = overhead(msgs);
    const before = messageTokens(out) + extra;
    if (before <= limit) return out;
    const task = ctx.task ?? msgs.find((m) => m.role === "user");
    const pinned = task ? [task] : [];
    const rest = msgs.filter((m) => m !== task && !(m.role === "custom" && m.customType === NOTE));
    const fixed = fallback(pinned, rest, limit - extra, ctx);
    const after = messageTokens(fixed) + extra;
    ctx.io.emit({
      type: "bounded-fallback", name: o.name ?? "bounded", phase: ctx.phase ?? "remember", turn: ctx.turn,
      before, after, overhead: extra, limit, window: ctx.window, exceeded: after > limit, messages: fixed,
    });
    return fixed;
  };
}
