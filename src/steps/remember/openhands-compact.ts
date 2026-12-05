import { compaction } from "../../lib/compaction";
import { safeCut, user } from "../../lib/msg";
import { summarize } from "../../lib/summarize";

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

/** OpenHands: condense when messages > maxSize (80) or tokens > 90% of the window. Keep the first `keepFirst` (4)
 *  messages and a tail (maxSize/2 − keepFirst − 1 messages, or enough to fit half the window); summarize the middle. */
export const openhandsCompact = (o: { maxSize?: number; keepFirst?: number } = {}) => {
  const maxSize = o.maxSize ?? 80, keepFirst = o.keepFirst ?? 4;
  return compaction("openhands",
    (s, io) => s.messages.length > maxSize || io.tokens(s.messages) > 0.9 * io.window,
    async (s, io) => {
      const ms = s.messages, head = ms.slice(0, keepFirst);
      let tail = ms.length > maxSize ? Math.floor(maxSize / 2) - keepFirst - 1 : ms.length - keepFirst;
      while (tail > 0 && io.tokens(head) + io.tokens(ms.slice(ms.length - tail)) > io.window / 2) tail--;
      const start = safeCut(ms, keepFirst), end = safeCut(ms, ms.length - tail);
      if (end <= start) return s;
      const summary = await summarize(io, ms.slice(start, end), PROMPT);
      return { ...s, messages: [...ms.slice(0, start), user(`<summary>\n${summary}\n</summary>`), ...ms.slice(end)] };
    });
};
