import type { Rewrite } from "../../core/types";
import { handoffMessage } from "../../lib/msg";

/** Pin a fixed plan or read the latest one. Stamp it first to preserve the reply's usage anchor. */
export function showPlan(plan: string | (() => string)): Rewrite {
  return (history) => {
    const text = typeof plan === "function" ? plan() : plan;
    if (!text) return history;
    const note = handoffMessage("plan", `Your plan:\n${text}`, []);
    return [note, ...history];
  };
}
