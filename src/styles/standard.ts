import type { Program } from "../core/types";
import { toolCalls } from "../lib/msg";
import { start, type SessionOptions } from "../session";

/** The built-in comparisons share this loop. Each style names only what it changes. */
export function standardLoop(options: SessionOptions): Program {
  return async (task, run) => {
    const session = start(task, run, options);
    let history = [session.task];

    for (let turn = 1; ; turn++) {
      const context = await session.view(history, turn);
      const reply = await session.query(context);

      if (session.isOverflow(reply)) {
        const smaller = await session.recover(history, turn);
        if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
        history = smaller;
        continue;
      }

      const results = await session.execute(reply, context, turn);
      history = [...history, reply, ...results];
      if (toolCalls(reply).length === 0) {
        return { messages: history, turns: turn, reason: "completed" };
      }

      // View-only styles use the CLI's history fallback only on overflow.
      if (options.remember) history = await session.remember(history, turn);
    }
  };
}
