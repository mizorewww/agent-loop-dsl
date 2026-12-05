import { estimateTokens } from "@earendil-works/pi-coding-agent";
import { askInContext, defineCompaction, extractXmlTag, overWindow, splitByTokens } from "../../lib/compaction";
import { handoffMessage, user } from "../../lib/msg";

// Condensed from gemini-cli's compression prompt and its two-pass (generate, then verify) flow.
const SYSTEM = `You are the component that summarizes internal chat history into a given structure. When the history grows too large, you distill it into a concise, structured XML snapshot. This snapshot is CRITICAL: it becomes the agent's only memory of the past. Preserve every crucial detail, plan, error and user directive. Output only:
<state_snapshot>
  <overall_goal/> <active_constraints/> <key_knowledge/> <artifact_trail/> <file_system_state/> <recent_actions/> <task_state/>
</state_snapshot>`;
const VERIFY = "Critically evaluate the <state_snapshot> you just generated. Did you omit any specific technical details, file paths, tool results, or user constraints mentioned in the history? If anything is missing or could be more precise, generate a FINAL, improved <state_snapshot>. Otherwise, repeat the exact same <state_snapshot> again.";
const SNAPSHOT = "gemini-snapshot";

/** Gemini CLI: past `threshold` of the window, compress the oldest (1 − preserve) of the history into a
 *  <state_snapshot>, then self-verify. Split at a pi cut point (a user or assistant message), by token estimate. */
export const geminiCompact = ({ threshold = 0.5, preserve = 0.3 } = {}) => defineCompaction({
  name: "gemini",
  when: overWindow(threshold),
  async rewrite(msgs, ctx) {
    const total = msgs.reduce((n, m) => n + estimateTokens(m), 0);
    const [old, recent] = splitByTokens(msgs, preserve * total);
    if (old.length === 0) return msgs;
    const anchor = old.some((m) => m.role === "custom" && m.customType === SNAPSHOT)
      ? "A previous <state_snapshot> exists in the history. You MUST integrate all still-relevant information from that snapshot into the new one."
      : "Generate a new <state_snapshot> based on the provided history.";
    const draft = await askInContext(old, `${anchor}\n\nFirst, reason in your scratchpad. Then, generate the updated <state_snapshot>.`, ctx, { system: SYSTEM });
    const final = await askInContext([...old, user(`Your draft:\n${draft}`, old)], VERIFY, ctx, { system: SYSTEM });
    const snapshot = extractXmlTag(final, "state_snapshot") ?? extractXmlTag(draft, "state_snapshot") ?? draft;
    return [handoffMessage(SNAPSHOT, `<state_snapshot>\n${snapshot}\n</state_snapshot>`, msgs), ...recent];
  },
});
