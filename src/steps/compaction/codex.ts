import type { Ctx, Messages } from "../../core/types";
import { askInContext, defineCompaction, keepLastTokens, windowUsed } from "../../lib/compaction";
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

interface CodexOptions {
  threshold?: number;
  userBudget?: number;
  maxTokens?: number;
}

async function createHandoff(history: Messages, ctx: Ctx, userBudget: number, maxTokens?: number) {
  const summary = await askInContext(history, PROMPT, ctx, { maxTokens });
  const users = history.filter((m) => m.role === "user");
  const recentUsers = keepLastTokens(users, userBudget);
  const note = handoffMessage("codex-summary", `${PREFIX}\n${summary}`, history);
  return [...recentUsers, note];
}

export function codexCompact({ threshold = 0.9, userBudget = 20_000, maxTokens }: CodexOptions = {}) {
  return defineCompaction({
    name: "codex",
    when: windowUsed(threshold),
    rewrite: (history, ctx) => createHandoff(history, ctx, userBudget, maxTokens),
  });
}
