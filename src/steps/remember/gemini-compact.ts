import type { AgentMessage } from "../../core";
import { compaction, over } from "../../lib/compaction";
import { textOf, user } from "../../lib/msg";

// Condensed from gemini-cli's compression prompt + its two-pass (generate, then verify) flow.
const SYSTEM = `You are the component that summarizes internal chat history into a given structure. When the history grows too large, you distill it into a concise, structured XML snapshot. This snapshot is CRITICAL: it becomes the agent's only memory of the past. Preserve every crucial detail, plan, error and user directive. Output only:
<state_snapshot>
  <overall_goal/> <active_constraints/> <key_knowledge/> <artifact_trail/> <file_system_state/> <recent_actions/> <task_state/>
</state_snapshot>`;
const VERIFY = "Critically evaluate the <state_snapshot> you just generated. Did you omit any specific technical details, file paths, tool results, or user constraints mentioned in the history? If anything is missing or could be more precise, generate a FINAL, improved <state_snapshot>. Otherwise, repeat the exact same <state_snapshot> again.";

/** gemini-cli findCompressSplitPoint: first turn start after `fraction` of the chars. Deviation: assistant messages
 *  also count as turn starts (a single-task pi transcript has no later user turns, so the original would no-op). */
function splitPoint(ms: AgentMessage[], fraction: number): number {
  const chars = ms.map((m) => JSON.stringify(m).length);
  const target = chars.reduce((a, b) => a + b, 0) * fraction;
  let acc = 0, last = 0;
  for (const [i, m] of ms.entries()) {
    if (m.role === "user" || m.role === "assistant") { if (acc >= target) return i; last = i; }
    acc += chars[i]!;
  }
  return last;
}

const extract = (t: string) => t.match(/<state_snapshot>(?:(?!<state_snapshot>)[\s\S])*<\/state_snapshot>/g)?.at(-1) ?? t.trim();

/** Gemini CLI: at 50% of the window, compress the oldest 70% (by chars) into a <state_snapshot>, then self-verify. */
export const geminiCompact = (o: { threshold?: number; preserve?: number } = {}) =>
  compaction("gemini", over((w) => (o.threshold ?? 0.5) * w), async (s, io) => {
    const cut = splitPoint(s.messages, 1 - (o.preserve ?? 0.3));
    if (cut === 0) return s;
    const old = s.messages.slice(0, cut);
    const anchor = old.some((m) => textOf(m).includes("<state_snapshot>"))
      ? "A previous <state_snapshot> exists in the history. You MUST integrate all still-relevant information from that snapshot into the new one."
      : "Generate a new <state_snapshot> based on the provided history.";
    const first = await io.llm({ system: SYSTEM, messages: [...old, user(`${anchor}\n\nFirst, reason in your scratchpad. Then, generate the updated <state_snapshot>.`)], tools: true });
    const draft = textOf(first).trim();
    const second = await io.llm({ system: SYSTEM, messages: [...old, user(`Your draft:\n${draft}`), user(VERIFY)], tools: true });
    const snapshot = extract(textOf(second)) || extract(draft) || draft;
    return { ...s, messages: [user(snapshot), ...s.messages.slice(cut)] };
  });
