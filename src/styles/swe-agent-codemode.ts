import { maskObservations } from "../steps/compaction/mask-observations";
import { codemode } from "../steps/tools/codemode";
import { viewLoop } from "./swe-agent";

/** SWE-agent's observation masking, and the model reaches the tools only through codemode scripts. */
export default viewLoop(maskObservations({ keepLast: 5 }), { tools: codemode({ mode: "only" }) });
