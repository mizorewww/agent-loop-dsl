/** Wrap a destructive rewrite with its trigger and a `compaction` log event (tokens before/after). */
import type { Cond, Step } from "../core";

export const compaction = (kind: string, trigger: Cond, rewrite: Step): Step => async (s, io) => {
  if (!trigger(s, io)) return s;
  const before = io.tokens(s.messages);
  const t = await rewrite(s, io);
  const compactions = ((t.mem.compactions as number) ?? 0) + 1;
  io.log("compaction", { kind, before, after: io.tokens(t.messages), msgsBefore: s.messages.length, msgsAfter: t.messages.length, turn: s.turn });
  return { ...t, mem: { ...t.mem, compactions } };
};

/** Trigger: transcript estimate exceeds `limit(window)` tokens. */
export const over = (limit: (window: number) => number): Cond => (s, io) => io.tokens(s.messages) > limit(io.window);
