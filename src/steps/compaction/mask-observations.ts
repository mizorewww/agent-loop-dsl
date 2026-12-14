import type { Messages } from "../../core/types";
import { defineCompaction, mask } from "../../lib/compaction";
import { textOf } from "../../lib/msg";

function observationIndices(history: Messages) {
  return history.flatMap((message, index) => message.role === "toolResult" ? [index] : []);
}

/** Mask a message list directly, e.g. before deciding whether to pay for a summary. */
export function maskOldResults(history: Messages, { keepLast = 5, keepFirst = 0 } = {}): Messages {
  const indices = observationIndices(history);
  if (indices.length <= keepFirst + keepLast) return history;

  const hidden = new Set(indices.slice(keepFirst, indices.length - keepLast));
  return history.map((message, index) => {
    if (message.role !== "toolResult" || !hidden.has(index)) return message;
    const lines = textOf(message).split("\n").length;
    return mask(message, `Old environment output: (${lines} lines omitted)`, history);
  });
}

/** SWE-agent counts the task as its first observation. Here only tool results count. */
export function maskObservations({ keepLast = 5, keepFirst = 0 } = {}) {
  return defineCompaction({
    name: "mask-observations",
    when: (history) => observationIndices(history).length > keepFirst + keepLast,
    rewrite: (history) => maskOldResults(history, { keepFirst, keepLast }),
  });
}
