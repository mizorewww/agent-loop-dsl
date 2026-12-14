import type { Program } from "../core/types";
import { start } from "../session";
import { agent } from "../agent";
import { maskObservations } from "../steps/compaction/mask-observations";
import { piCompact } from "../steps/compaction/pi";
import { reflectOnErrors } from "../steps/remember/reflect-on-errors";
import { PLAN_PROMPT } from "../steps/init/plan";
import { showPlan } from "../steps/view/show-plan";

const planExecute: Program = async (task, run) => {
  const session = start(task, run);
  const plan = await session.ask([session.task], PLAN_PROMPT);

  const execute = agent({
    view: [maskObservations({ keepLast: 8 }), showPlan(plan)],
    remember: [piCompact(), reflectOnErrors(3)],
  });

  return execute(task, run);
};

export default planExecute;
