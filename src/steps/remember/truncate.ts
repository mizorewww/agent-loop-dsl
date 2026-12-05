import { compaction, over } from "../../lib/compaction";
import { safeCut, user } from "../../lib/msg";

/** No-LLM baseline: past `threshold`·window, drop the oldest messages (keeping the task) down to `target`·window. */
export const truncate = (o: { threshold?: number; target?: number } = {}) =>
  compaction("truncate", over((w) => (o.threshold ?? 0.8) * w), async (s, io) => {
    const [task, ...rest] = s.messages;
    let i = 0;
    while (i < rest.length - 1 && io.tokens(rest.slice(i)) > (o.target ?? 0.5) * io.window) i++;
    i = safeCut(rest, i);
    return { ...s, messages: [task!, user(`[${i} earlier messages were dropped to save context]`), ...rest.slice(i)] };
  });
