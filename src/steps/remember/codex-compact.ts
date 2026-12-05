import type { AgentMessage } from "../../core";
import { compaction, over } from "../../lib/compaction";
import { textOf, user } from "../../lib/msg";

// Prompts from openai/codex (codex-rs/core/templates/compact/*.md).
const PROMPT = `You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

Include:
- Current progress and key decisions made
- Important context, constraints, or user preferences
- What remains to be done (clear next steps)
- Any critical data, examples, or references needed to continue

Be concise, structured, and focused on helping the next LLM seamlessly continue the work.`;
const PREFIX = `Another language model started to solve this problem and produced a summary of its thinking process. You also have access to the state of the tools that were used by that language model. Use this to build on the work that has already been done and avoid duplicating work. Here is the summary produced by the other language model, use the information in this summary to assist with your own analysis:`;

/** Codex: at ~90% of the window, ask the model (on the full history) for a handoff summary; the new history is the
 *  most recent real user messages (≤ 20k tokens, newest first) followed by the prefixed summary. */
export const codexCompact = (o: { threshold?: number; userBudget?: number } = {}) =>
  compaction("codex", over((w) => (o.threshold ?? 0.9) * w), async (s, io) => {
    const a = await io.llm({ system: s.system, messages: [...s.messages, user(PROMPT)], tools: true });
    const kept: AgentMessage[] = [];
    let budget = o.userBudget ?? 20_000;
    for (const m of s.messages.filter((m) => m.role === "user" && !textOf(m).startsWith(PREFIX)).reverse()) {
      if ((budget -= io.tokens([m])) < 0) break;
      kept.unshift(m);
    }
    return { ...s, messages: [...kept, user(`${PREFIX}\n${textOf(a).trim()}`)] };
  });
