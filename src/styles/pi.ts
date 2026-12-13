import type { Program, Rewrite, Toolset } from "../core/types";
import { start } from "../session";
import { toolCalls } from "../lib/msg";
import { piCompact } from "../steps/compaction/pi";

/** Loop that rewrites `history` destructively with `compact` after each nonterminal turn (and on overflow). */
export function compactingLoop(compact: Rewrite, options?: { tools?: Toolset }): Program {
  return async (task, run) => {
    const session = start(task, run, options);
    let history = [session.task];

    for (let turn = 1; ; turn++) {
      const reply = await session.query(history);
      if (session.isOverflow(reply)) {
        const smaller = await session.recover(history, turn, compact);
        if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
        history = smaller;
        continue;
      }

      const results = await session.execute(reply, history, turn);
      history = [...history, reply, ...results];
      if (toolCalls(reply).length === 0) {
        return { messages: history, turns: turn, reason: "completed" };
      }

      history = await session.remember(history, turn, compact);
    }
  };
}

/** pi: near the window limit, summarize everything but the newest ~20k tokens. */
export default compactingLoop(piCompact());
