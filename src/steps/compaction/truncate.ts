import type { Messages } from "../../core/types";
import { defineCompaction, splitByTokens, windowUsed } from "../../lib/compaction";
import { handoffMessage } from "../../lib/msg";

const NOTE = "truncation-note";

/** Keep the original task and one note ahead of the newest complete tool exchanges. */
function truncateHistory(history: Messages, budget: number): Messages {
  const task = history.find((m) => m.role === "user");
  const work = history.filter((m) => m !== task && !(m.role === "custom" && m.customType === NOTE));
  const [dropped, recent] = splitByTokens(work, budget);
  if (!dropped.length) return history;

  const note = handoffMessage(NOTE, "[Earlier messages were dropped to save context.]", history);
  return task ? [task, note, ...recent] : [note, ...recent];
}

export function truncate({ threshold = 0.8, target = 0.5 } = {}) {
  return defineCompaction({
    name: "truncate",
    when: windowUsed(threshold),
    rewrite: (history, ctx) => truncateHistory(history, target * ctx.window),
  });
}
