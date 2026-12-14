import { agent } from "../agent";
import { piCompact } from "../steps/compaction/pi";
import { codemode } from "../steps/tools/codemode";

/** pi compaction, and the model reaches the tools only through codemode scripts. */
export default agent({
  tools: codemode({ mode: "only" }),
  remember: piCompact(),
});
