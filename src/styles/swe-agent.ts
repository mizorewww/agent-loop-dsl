import type { Program, Rewrite, Toolset } from "../core/types";
import { start } from "../session";
import { toolCalls } from "../lib/msg";
import { maskObservations } from "../steps/compaction/mask-observations";

/** Loop that projects `history` through `view` before each model call, leaving `history` untouched. */
export function viewLoop(view: Rewrite, options?: { tools?: Toolset }): Program {
  return async (task, run) => {
    const session = start(task, run, options);
    let history = [session.task];

    for (let turn = 1; ; turn++) {
      const context = await session.view(history, turn, view);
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
    }
  };
}

/** Mask all but the five newest tool results in the model input. Keep the originals in history. */
export default viewLoop(maskObservations({ keepLast: 5 }));
