import { defineCompaction, mask } from "../../lib/compaction";
import { textOf } from "../../lib/msg";
import type { Messages } from "../../core/types";

const observations = (msgs: Messages) => msgs.flatMap((m, i) => (m.role === "toolResult" ? [i] : []));

/**
 * SWE-agent `last_n_observations`: tool outputs other than the first `keepFirst` and the last `keepLast` are replaced
 * by a one-line stub. (SWE-agent's "first observation" is its instance template, i.e. pi's task message, which is never
 * a tool result, hence `keepFirst = 0`.) Usually placed in `view`, where the transcript itself is untouched.
 */
export const maskObservations = ({ keepLast = 5, keepFirst = 0 } = {}) => defineCompaction({
  name: "mask-observations",
  when: (msgs) => observations(msgs).length > keepFirst + keepLast,
  rewrite(msgs) {
    const obs = observations(msgs);
    const hide = new Set(obs.slice(keepFirst, obs.length - keepLast));
    return msgs.map((m, i) => (hide.has(i) && m.role === "toolResult"
      ? mask(m, `Old environment output: (${textOf(m).split("\n").length} lines omitted)`, msgs)
      : m));
  },
});
