import { agent } from "../agent";
import { maskObservations } from "../steps/compaction/mask-observations";
import { codemode } from "../steps/tools/codemode";

/** SWE-agent's observation masking, and the model reaches the tools only through codemode scripts. */
export default agent({
  tools: codemode({ mode: "only" }),
  view: maskObservations({ keepLast: 5 }),
});
