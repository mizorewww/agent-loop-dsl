import { agent, compaction, maskOldResults, splitByTokens, tokens, windowUsed } from "../src/dsl";

export const hybrid = compaction({
  name: "mask-then-summarize",
  when: windowUsed(0.8),

  async rewrite(history, { window, overflow, summarize }) {
    const masked = maskOldResults(history, { keepLast: 5 });
    if (!overflow && tokens(masked) <= window * 0.6) return masked;

    const [task, ...work] = masked;
    const [older, recent] = splitByTokens(work, 16_000);
    if (!task || !older.length) return masked;

    const summary = await summarize([task, ...older], { maxTokens: 2_000 });
    return [task, summary, ...recent];
  },
});

export default agent({ remember: hybrid });
