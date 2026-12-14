import type { Messages } from "../../core/types";
import { defineCompaction, mask } from "../../lib/compaction";
import { textOf } from "../../lib/msg";

function countResults(history: Messages) {
  return history.filter((message) => message.role === "toolResult").length;
}

/** Mask a message list directly, e.g. before deciding whether to pay for a summary. */
export function maskOldResults(history: Messages, { keepLast = 5, keepFirst = 0 } = {}): Messages {
  const end = countResults(history) - keepLast;
  if (end <= keepFirst) return history;

  let position = 0;
  return history.map((message) => {
    if (message.role !== "toolResult") return message;
    const index = position++;
    if (index < keepFirst || index >= end) return message;
    const lines = textOf(message).split("\n").length;
    return mask(message, `Old environment output: (${lines} lines omitted)`, history);
  });
}

/** SWE-agent counts the task as its first observation. Here only tool results count. */
export function maskObservations({ keepLast = 5, keepFirst = 0 } = {}) {
  return defineCompaction({
    name: "mask-observations",
    when: (history) => countResults(history) > keepFirst + keepLast,
    rewrite: (history) => maskOldResults(history, { keepFirst, keepLast }),
  });
}
