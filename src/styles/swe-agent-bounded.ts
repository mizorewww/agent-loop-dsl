import { agent } from "../agent";
import type { Rewrite } from "../core/types";
import { bounded } from "../steps/compaction/bounded";
import { maskObservations } from "../steps/compaction/mask-observations";

const mask = maskObservations({ keepLast: 5 });

/** `bounded` only checks turns where a compaction fired, and the mask does not fire until there are more than 5
 *  outputs, yet 5 large outputs alone can exceed the window. Report every view as an attempt, so the bound is checked
 *  on every turn (bounded still returns the masked view unchanged whenever it is within the limit). */
const maskEveryTurn: Rewrite = (msgs, ctx) => {
  if (ctx.attempt) ctx.attempt.fired = true;
  return mask(msgs, ctx);
};

/** SWE-agent held to the window: the masked view, and if that is still over 0.9·window, bounded's fallback keeps the
 *  newest turns of the view. Only the projection changes; the transcript stays untouched, like swe-agent. */
export default agent({ view: bounded(maskEveryTurn, { limit: 0.9 }) });
