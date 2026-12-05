import type { Messages } from "../../core/types";
import { defineCompaction, estimate, splitByTokens, summarize, tokens } from "../../lib/compaction";
import { handoffMessage } from "../../lib/msg";

// Condensed from OpenHands' LLMSummarizingCondenser prompt.
const PROMPT = `You are maintaining a context-aware state summary for an interactive agent. The conversation above contains the events to be forgotten (and possibly a previous summary). Track:
USER_CONTEXT: (essential user requirements, goals, clarifications)
TASK_TRACKING: (active tasks with status)
COMPLETED: (tasks completed so far, with brief results)
PENDING: (tasks that still need to be done)
CURRENT_STATE: (current variables, data structures, or relevant state)
CODE_STATE: (file paths, function signatures, data structures)
TESTS: (failing cases, error messages, outputs)
CHANGES: (code edits, variable updates)
DEPS: (dependencies, imports, external calls)
VERSION_CONTROL_STATUS: (repository state, current branch, PR status, commit history)
Prioritize keeping what is needed to continue the work.`;

/** Move a cut back so it never lands on a tool result (which must stay after its call). */
const callBoundary = (msgs: Messages, i: number) => {
  while (i > 0 && msgs[i]?.role === "toolResult") i--;
  return i;
};

const SUMMARY = "openhands-summary";

/** OpenHands: condense when there are more than `maxSize` messages or tokens pass 90% of the window. Keep the first
 *  `keepFirst` messages and a tail (maxSize/2 − keepFirst − 1 messages, and at most half the window); summarize the
 *  middle out of band, previous summary included. */
export const openhandsCompact = ({ maxSize = 80, keepFirst = 4 } = {}) => defineCompaction({
  name: "openhands",
  when: (msgs, ctx) => msgs.length > maxSize || tokens(msgs) > 0.9 * ctx.window,
  async rewrite(msgs, ctx) {
    // The head stops before a previous summary, so that summary is folded into the new one (never kept twice).
    const previous = msgs.findIndex((m) => m.role === "custom" && m.customType === SUMMARY);
    const start = callBoundary(msgs, previous >= 0 ? Math.min(previous, keepFirst) : keepFirst);
    const head = msgs.slice(0, start);
    const [, tail] = splitByTokens(msgs.slice(start), ctx.window / 2 - estimate(head));
    let end = msgs.length - tail.length;
    if (msgs.length > maxSize) end = Math.max(end, callBoundary(msgs, msgs.length - (Math.floor(maxSize / 2) - keepFirst - 1)));
    if (end <= start) return msgs;
    const summary = await summarize(msgs.slice(start, end), PROMPT, ctx);
    return [...head, handoffMessage(SUMMARY, `<summary>\n${summary}\n</summary>`, msgs), ...msgs.slice(end)];
  },
});
