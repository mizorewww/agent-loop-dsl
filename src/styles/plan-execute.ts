import type { Program } from "../core/types";
import { start } from "../session";
import { toolCalls } from "../lib/msg";
import { maskObservations } from "../steps/compaction/mask-observations";
import { piCompact } from "../steps/compaction/pi";
import { reflectOnErrors } from "../steps/remember/reflect-on-errors";
import { PLAN_PROMPT } from "../steps/init/plan";
import { showPlan } from "../steps/view/show-plan";

/** Plan first and keep the plan in view; mask old outputs; pi-compact; nudge after 3 tool errors in a row. */
const planExecute: Program = async (task, run) => {
  const session = start(task, run, {
    remember: [piCompact(), reflectOnErrors(3)],
  });
  let history = [session.task];

  const plan = await session.ask(history, PLAN_PROMPT);
  const view = [maskObservations({ keepLast: 8 }), showPlan(plan)];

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

    history = await session.remember(history, turn);
  }
};

export default planExecute;
