import {
  defineCompaction, estimate, extractXmlTag, inContextRequest, pastWindow, splitByTokens, summarize, summaryText,
} from "../../lib/compaction";
import { isContextOverflow } from "@earendil-works/pi-ai";
import { handoffMessage } from "../../lib/msg";

// Condensed from gemini-cli's compression prompt and its two-pass (generate, then verify) flow.
const SYSTEM = `You are the component that summarizes internal chat history into a given structure. When the history grows too large, you distill it into a concise, structured XML snapshot. This snapshot is CRITICAL: it becomes the agent's only memory of the past. Preserve every crucial detail, plan, error and user directive. Output only:
<state_snapshot>
  <overall_goal/> <active_constraints/> <key_knowledge/> <artifact_trail/> <file_system_state/> <recent_actions/> <task_state/>
</state_snapshot>`;
const VERIFY = "Critically evaluate the <state_snapshot> you just generated. Did you omit any specific technical details, file paths, tool results, or user constraints mentioned in the history? If anything is missing or could be more precise, generate a FINAL, improved <state_snapshot>. Otherwise, repeat the exact same <state_snapshot> again.";
const SNAPSHOT = "gemini-snapshot";

/** The snapshot's inner text: the last complete <state_snapshot> block, else the text without a (cut-off) opening tag. */
const unwrap = (text: string) =>
  extractXmlTag(text, "state_snapshot") ?? text.replace(/^[\s\S]*?<state_snapshot>/, "").replace(/<\/state_snapshot>[\s\S]*$/, "").trim();

/** Gemini CLI: past `threshold` of the window, compress the oldest (1 − preserve) of the history into a
 *  <state_snapshot>, then self-verify (each pass capped at `maxTokens`). Split at a pi cut point (a user or assistant message), by token estimate. */
export const geminiCompact = ({ threshold = 0.5, preserve = 0.3, maxTokens = undefined as number | undefined } = {}) => defineCompaction({
  name: "gemini",
  ...pastWindow(threshold),
  async rewrite(msgs, ctx) {
    const [old, recent] = splitByTokens(msgs, preserve * estimate(msgs));
    if (old.length === 0) return msgs;
    const anchor = old.some((m) => m.role === "custom" && m.customType === SNAPSHOT)
      ? "A previous <state_snapshot> exists in the history. You MUST integrate all still-relevant information from that snapshot into the new one."
      : "Generate a new <state_snapshot> based on the provided history.";
    // Pass 1 drafts; pass 2 continues that same conversation (draft as the model's own turn) and verifies it.
    // Tools stay declared (the history has tool calls) but are switched off.
    const cap = { maxTokens };
    const wrap = (snapshot: string) => [handoffMessage(SNAPSHOT, `<state_snapshot>\n${snapshot}\n</state_snapshot>`, msgs), ...recent];
    // Out of band when the context has overflowed (before or during either pass), like askInContext.
    const outOfBand = async () => wrap(unwrap(await summarize(old, `${SYSTEM}\n\n${anchor}`, ctx, cap)));
    if (ctx.overflow) return outOfBand();
    const ask = inContextRequest(old, `${anchor}\n\nFirst, reason in your scratchpad. Then, generate the updated <state_snapshot>.`, ctx, SYSTEM, cap);
    const first = await ctx.io.llm(ask, ctx.signal);
    if (isContextOverflow(first, ctx.io.model.contextWindow)) return outOfBand();
    const draft = summaryText(first, "snapshot", cap);
    const second = await ctx.io.llm(inContextRequest([...ask.messages, first], VERIFY, ctx, SYSTEM, cap), ctx.signal);
    if (isContextOverflow(second, ctx.io.model.contextWindow)) return wrap(unwrap(draft));
    return wrap(unwrap(summaryText(second, "snapshot", cap)) || unwrap(draft));
  },
});
