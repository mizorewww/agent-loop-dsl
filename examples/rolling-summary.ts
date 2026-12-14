import { agent, compaction, splitByTokens, windowUsed } from "../src/dsl";

const PROMPT = "Update the previous summary. Keep user constraints, decisions, changed files, failing tests and next steps.";

export const rollingSummary = compaction({
  name: "rolling-summary",
  when: windowUsed(0.8),

  async rewrite(history, { summarize }) {
    const [task, ...work] = history;
    const [older, recent] = splitByTokens(work, 16_000);
    if (!task || !older.length) return history;

    const summary = await summarize([task, ...older], { prompt: PROMPT, maxTokens: 2_000 });
    return [task, summary, ...recent];
  },
});

export default agent({ remember: rollingSummary });
