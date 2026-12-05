import { askInContext, defineCompaction, keepLastTokens, pastWindow } from "../../lib/compaction";
import { handoffMessage } from "../../lib/msg";

// Prompts from openai/codex (codex-rs/core/templates/compact/*.md).
const PROMPT = `You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

Include:
- Current progress and key decisions made
- Important context, constraints, or user preferences
- What remains to be done (clear next steps)
- Any critical data, examples, or references needed to continue

Be concise, structured, and focused on helping the next LLM seamlessly continue the work.`;
const PREFIX = `Another language model started to solve this problem and produced a summary of its thinking process. You also have access to the state of the tools that were used by that language model. Use this to build on the work that has already been done and avoid duplicating work. Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:`;

/** Codex: past `threshold` of the window, ask the model in context for a handoff summary. The new history is the
 *  most recent real user messages (≤ userBudget tokens) followed by the prefixed summary (capped at `maxTokens`). */
export const codexCompact = ({ threshold = 0.9, userBudget = 20_000, maxTokens = undefined as number | undefined } = {}) => defineCompaction({
  name: "codex",
  ...pastWindow(threshold),
  async rewrite(msgs, ctx) {
    const summary = await askInContext(msgs, PROMPT, ctx, { maxTokens });
    const realUserMessages = keepLastTokens(msgs.filter((m) => m.role === "user"), userBudget);
    return [...realUserMessages, handoffMessage("codex-summary", `${PREFIX}\n${summary}`, msgs)];
  },
});
