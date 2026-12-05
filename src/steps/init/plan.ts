import type { Rewrite } from "../../core/types";
import { askInContext } from "../../lib/compaction";

/** Plan-and-execute: before the first turn, ask for a numbered plan (tools off) and hand it to `onPlan`. */
export const plan = (onPlan: (plan: string) => void): Rewrite => async (msgs, ctx) => {
  onPlan(await askInContext(msgs, "Before acting, write a short numbered plan. Do not call tools.", ctx));
  return msgs;
};
