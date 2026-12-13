import { piCompact } from "../steps/compaction/pi";
import { codemode } from "../steps/tools/codemode";
import { compactingLoop } from "./pi";

/** pi compaction, and the model reaches the tools only through codemode scripts. */
export default compactingLoop(piCompact(), { tools: codemode({ mode: "only" }) });
