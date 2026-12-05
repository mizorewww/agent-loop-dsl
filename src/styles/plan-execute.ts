import { agent } from "../agent";
import { plan } from "../steps/init/plan";
import { showPlan } from "../steps/view/show-plan";
import { maskObservations } from "../steps/compaction/mask-observations";
import { piCompact } from "../steps/compaction/pi";
import { reflectOnErrors } from "../steps/remember/reflect-on-errors";

/** Plan first and keep the plan in view; mask old outputs; pi-compact; nudge after 3 tool errors in a row. */
export default agent(() => {
  let current = "";
  return {
    init: plan((p) => (current = p)),
    view: [maskObservations({ keepLast: 8 }), showPlan(() => current)],
    remember: [piCompact(), reflectOnErrors(3)],
  };
});
