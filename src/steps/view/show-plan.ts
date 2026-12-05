import type { Rewrite } from "../../core/types";
import { handoffMessage } from "../../lib/msg";

/** Pin the current plan at the top of what the model sees (as a pi custom message, so `role === "user"` filters
 *  such as codex's still see only real user messages; stamped first so reply usage still anchors). */
export const showPlan = (getPlan: () => string): Rewrite => (msgs) => {
  const plan = getPlan();
  return plan ? [handoffMessage("plan", `Your plan:\n${plan}`, []), ...msgs] : msgs;
};
