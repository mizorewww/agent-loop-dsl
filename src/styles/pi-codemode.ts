import { piCompact } from "../steps/compaction/pi";
import { codemode } from "../steps/tools/codemode";
import { standardLoop } from "./standard";

/** pi compaction, and the model reaches the tools only through codemode scripts. */
export default standardLoop({
  tools: codemode({ mode: "only" }),
  remember: piCompact(),
});
