import type { Program } from "../core/types";
import { start } from "../session";
import { toolCalls } from "../lib/msg";

/** No compaction: the plain loop keeps every message. The reference arm for compaction experiments (run it with a
 *  window large enough that the task never overflows). */
const none: Program = async (task, run) => {
  const session = start(task, run);
  let history = [session.task];

  for (let turn = 1; ; turn++) {
    const reply = await session.query(history);
    if (session.isOverflow(reply)) {
      const smaller = await session.recover(history, turn);
      if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
      history = smaller;
      continue;
    }

    const results = await session.execute(reply, history, turn);
    history = [...history, reply, ...results];
    if (toolCalls(reply).length === 0) {
      return { messages: history, turns: turn, reason: "completed" };
    }
  }
};

export default none;
