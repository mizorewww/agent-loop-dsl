import { compaction, type CompactionContext } from "../../compaction";
import type { Messages } from "../../core/types";
import { splitByTokens, windowUsed } from "../../lib/compaction";

const NOTE = "truncation-note";

/** Keep the original task and one note ahead of the newest complete tool exchanges. */
function truncateHistory(history: Messages, { window, note }: CompactionContext, target: number): Messages {
  const task = history.find((m) => m.role === "user");
  const work = history.filter((m) => m !== task && !(m.role === "custom" && m.customType === NOTE));
  const [dropped, recent] = splitByTokens(work, target * window);
  if (!dropped.length) return history;

  const marker = note("[Earlier messages were dropped to save context.]", NOTE);
  return task ? [task, marker, ...recent] : [marker, ...recent];
}

export function truncate({ threshold = 0.8, target = 0.5 } = {}) {
  return compaction({
    name: "truncate",
    when: windowUsed(threshold),
    rewrite: (history, ctx) => truncateHistory(history, ctx, target),
  });
}
