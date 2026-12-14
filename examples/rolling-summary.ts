import {
  agent, askInContext, defineCompaction, handoffMessage, splitByTokens, windowUsed,
  type Ctx, type Messages,
} from "../src/dsl";

const PROMPT = "Update the previous summary. Keep user constraints, decisions, changed files, failing tests and next steps.";

async function summarizeOlder(history: Messages, ctx: Ctx) {
  // This loop always keeps the original task first.
  const [task, ...work] = history;
  const [older, recent] = splitByTokens(work, 16_000);
  if (!task || !older.length) return history;

  const summary = await askInContext([task, ...older], PROMPT, ctx, { maxTokens: 2_000 });
  const note = handoffMessage("rolling-summary", summary, history);
  return [task, note, ...recent];
}

export const rollingSummary = defineCompaction({
  name: "rolling-summary",
  when: windowUsed(0.8),
  rewrite: summarizeOlder,
});

export default agent({ remember: rollingSummary });
