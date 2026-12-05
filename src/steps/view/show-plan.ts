import type { Step } from "../../core";
import { user } from "../../lib/msg";

/** Pin mem.plan at the top of the view. */
export const showPlan: Step = async (s) =>
  s.mem.plan ? { ...s, context: [user(`Your plan:\n${s.mem.plan}`), ...s.context] } : s;
