import type { Rewrite } from "../../core/types";
import { user } from "../../lib/msg";

/** Pin the current plan at the top of what the model sees. */
export const showPlan = (getPlan: () => string): Rewrite => (msgs) => {
  const plan = getPlan();
  return plan ? [user(`Your plan:\n${plan}`), ...msgs] : msgs;
};
