import { defineCompaction, overWindow, splitByTokens } from "../../lib/compaction";
import { handoffMessage } from "../../lib/msg";

const NOTE = "truncation-note";

/** No-LLM baseline: past `threshold` of the window, drop the oldest messages (keeping the task and one note) until
 *  about `target` of the window is left. Cuts at pi's cut points, so a tool call never loses its result. */
export const truncate = ({ threshold = 0.8, target = 0.5 } = {}) => defineCompaction({
  name: "truncate",
  when: overWindow(threshold),
  rewrite(msgs, ctx) {
    const task = msgs.find((m) => m.role === "user");
    const rest = msgs.filter((m) => m !== task && !(m.role === "custom" && m.customType === NOTE));
    const [dropped, kept] = splitByTokens(rest, target * ctx.window);
    if (dropped.length === 0) return msgs;
    const note = handoffMessage(NOTE, "[Earlier messages were dropped to save context.]", msgs);
    return [...(task ? [task] : []), note, ...kept];
  },
});
