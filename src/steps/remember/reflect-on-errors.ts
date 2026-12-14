import type { AgentMessage, Rewrite } from "../../core/types";
import { handoffMessage } from "../../lib/msg";

const NUDGE = "nudge";

/** Count failing tool results at the end of the transcript, stopping at the last success or nudge. */
function errorStreak(messages: AgentMessage[]): number {
  let streak = 0;

  for (const message of messages.toReversed()) {
    if (message.role === "custom" && message.customType === NUDGE) break;
    if (message.role !== "toolResult") continue;
    if (!message.isError) break;
    streak++;
  }

  return streak;
}

/** After `k` failing tool calls in a row, append a nudge to step back and revise the plan. */
export function reflectOnErrors(k = 3): Rewrite {
  return (messages) => {
    if (messages.at(-1)?.role !== "toolResult") return messages;

    const streak = errorStreak(messages);
    if (streak < k) return messages;

    const nudge = handoffMessage(
      NUDGE,
      `${streak} tool errors in a row. Stop, reflect on what is going wrong, and revise your plan before continuing.`,
      messages,
    );
    return [...messages, nudge];
  };
}
