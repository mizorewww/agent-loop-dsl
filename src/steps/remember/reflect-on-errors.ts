import type { Step } from "../../core";
import { user } from "../../lib/msg";

/** After `k` failing tool results in a row, append a nudge to step back and revise the plan. */
export const reflectOnErrors = (k = 3): Step => async (s) => {
  const results = s.fresh.filter((m) => m.role === "toolResult");
  const streak = results.length === 0 ? (s.mem.errStreak as number ?? 0)
    : results.every((m) => m.role === "toolResult" && m.isError) ? (s.mem.errStreak as number ?? 0) + results.length : 0;
  if (streak < k) return { ...s, mem: { ...s.mem, errStreak: streak } };
  const nudge = user(`${streak} tool errors in a row. Stop, reflect on what is going wrong, and revise your plan before continuing.`);
  return { ...s, messages: [...s.messages, nudge], mem: { ...s.mem, errStreak: 0 } };
};
