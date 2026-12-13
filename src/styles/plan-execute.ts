import type { Program } from "../core/types";
import { start } from "../session";
import { handoffMessage, toolCalls } from "../lib/msg";
import { maskObservations } from "../steps/compaction/mask-observations";
import { piCompact } from "../steps/compaction/pi";
import { reflectOnErrors } from "../steps/remember/reflect-on-errors";

const PLAN_PROMPT = "Before acting, write a short numbered plan. Do not call tools.";

/** Plan first and keep the plan in view; mask old outputs; pi-compact; nudge after 3 tool errors in a row. */
const planExecute: Program = async (task, run) => {
  const session = start(task, run);
  let history = [session.task];

  const plan = await session.ask(history, PLAN_PROMPT);
  const mask = maskObservations({ keepLast: 8 });
  const remember = [piCompact(), reflectOnErrors(3)];

  for (let turn = 1; ; turn++) {
    const masked = await session.view(history, turn, mask);
    const context = plan ? [handoffMessage("plan", `Your plan:\n${plan}`, []), ...masked] : masked;

    const reply = await session.query(context);
    if (session.isOverflow(reply)) {
      const smaller = await session.recover(history, turn, remember);
      if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
      history = smaller;
      continue;
    }

    const results = await session.execute(reply, context, turn);
    history = [...history, reply, ...results];
    if (toolCalls(reply).length === 0) {
      return { messages: history, turns: turn, reason: "completed" };
    }

    history = await session.remember(history, turn, remember);
  }
};

export default planExecute;
