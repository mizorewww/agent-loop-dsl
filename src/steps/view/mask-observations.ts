import type { AgentMessage, Step } from "../../core";
import { textOf } from "../../lib/msg";

/** SWE-agent `last_n_observations`: older tool outputs are elided in the view only; the transcript is untouched.
 *  The first observation is never elided (it holds the instance template in SWE-agent). */
export const maskObservations = (n = 5): Step => async (s) => {
  const obs = s.context.flatMap((m, i) => (m.role === "toolResult" ? [i] : []));
  const omit = new Set(obs.slice(1, Math.max(0, obs.length - n)));
  const context = s.context.map((m, i): AgentMessage => omit.has(i) && m.role === "toolResult"
    ? { ...m, content: [{ type: "text", text: `Old environment output: (${textOf(m).split("\n").length} lines omitted)` }] }
    : m);
  return { ...s, context };
};
