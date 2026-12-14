import type { Rewrite } from "../../core/types";
import { askInContext } from "../../lib/compaction";

export const PLAN_PROMPT = "Before acting, write a short numbered plan. Do not call tools.";

/** Plan-and-execute: before the first turn, ask for a numbered plan (tools off) and hand it to `onPlan`. */
export const plan = (onPlan: (plan: string) => void): Rewrite => async (msgs, ctx) => {
  onPlan(await askInContext(msgs, PLAN_PROMPT, ctx, { purpose: "plan" }));
  return msgs;
};
