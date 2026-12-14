import { agent } from "../agent";
import { piCompact } from "../steps/compaction/pi";

/** pi: near the window limit, summarize everything but the newest ~20k tokens. */
export default agent({
  remember: piCompact(),
});
