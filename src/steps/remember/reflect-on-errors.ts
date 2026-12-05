import type { AgentMessage, Rewrite } from "../../core/types";
import { handoffMessage } from "../../lib/msg";

const NUDGE = "nudge";

/** Failing tool results in a row at the end of the transcript, back to the last success or nudge. */
function errorStreak(msgs: AgentMessage[]): number {
  let n = 0;
  for (const m of msgs.toReversed()) {
    if (m.role === "custom" && m.customType === NUDGE) break;
    if (m.role === "toolResult") { if (!m.isError) break; n++; }
  }
  return n;
}

/** After `k` failing tool calls in a row, append a nudge to step back and revise the plan. */
export const reflectOnErrors = (k = 3): Rewrite => (msgs) => {
  const streak = errorStreak(msgs);
  if (streak < k || msgs.at(-1)?.role !== "toolResult") return msgs;
  return [...msgs, handoffMessage(NUDGE, `${streak} tool errors in a row. Stop, reflect on what is going wrong, and revise your plan before continuing.`, msgs)];
};
