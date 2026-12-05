import type { Step } from "../../core";
import { lastAssistant, toolCalls } from "../../lib/msg";

/** Stop when this turn's model answer has no tool calls. */
export const noToolCalls: Step = async (s) => {
  const a = lastAssistant(s.fresh);
  return a && toolCalls(a).length === 0 ? { ...s, done: true, reason: "completed" } : s;
};
