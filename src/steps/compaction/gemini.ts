import type { Ctx, Messages } from "../../core/types";
import { isContextOverflow } from "../../core/overflow";
import {
  defineCompaction, estimate, extractXmlTag, inContextRequest, splitByTokens, summarize, summaryText, windowUsed,
} from "../../lib/compaction";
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

interface GeminiOptions {
  threshold?: number;
  preserve?: number;
  maxTokens?: number;
}

async function draftAndVerify(older: Messages, ctx: Ctx, maxTokens?: number) {
  const hasSnapshot = older.some((m) => m.role === "custom" && m.customType === SNAPSHOT);
  const prompt = hasSnapshot
    ? "A previous <state_snapshot> exists in the history. You MUST integrate all still-relevant information from that snapshot into the new one."
    : "Generate a new <state_snapshot> based on the provided history.";
  const cap = { maxTokens };
  const outOfBand = () => summarize(older, `${SYSTEM}\n\n${prompt}`, ctx, cap);
  if (ctx.overflow) return outOfBand();

  const instruction = `${prompt}\n\nFirst, reason in your scratchpad. Then, generate the updated <state_snapshot>.`;
  const request = inContextRequest(older, instruction, ctx, SYSTEM, cap);
  const first = await ctx.io.llm(request, ctx.signal);
  if (isContextOverflow(first, ctx.io)) return outOfBand();
  const draft = summaryText(first, "snapshot", cap);

  // Continue the same conversation with the draft as the assistant's reply.
  const review = inContextRequest([...request.messages, first], VERIFY, ctx, SYSTEM, cap);
  const second = await ctx.io.llm(review, ctx.signal);
  if (isContextOverflow(second, ctx.io)) return draft;
  return summaryText(second, "snapshot", cap) || draft;
}

async function createSnapshot(history: Messages, ctx: Ctx, preserve: number, maxTokens?: number) {
  const [older, recent] = splitByTokens(history, preserve * estimate(history));
  if (!older.length) return history;

  const snapshot = unwrap(await draftAndVerify(older, ctx, maxTokens));
  const note = handoffMessage(SNAPSHOT, `<state_snapshot>\n${snapshot}\n</state_snapshot>`, history);
  return [note, ...recent];
}

export function geminiCompact({ threshold = 0.5, preserve = 0.3, maxTokens }: GeminiOptions = {}) {
  return defineCompaction({
    name: "gemini",
    when: windowUsed(threshold),
    rewrite: (history, ctx) => createSnapshot(history, ctx, preserve, maxTokens),
  });
}
