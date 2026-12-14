import { maskObservations } from "../steps/compaction/mask-observations";
import { codemode } from "../steps/tools/codemode";
import { standardLoop } from "./standard";

/** SWE-agent's observation masking, and the model reaches the tools only through codemode scripts. */
export default standardLoop({
  tools: codemode({ mode: "only" }),
  view: maskObservations({ keepLast: 5 }),
});
