import { geminiCompact } from "../steps/compaction/gemini";
import { standardLoop } from "./standard";

/** Gemini CLI: at 50% of the window, fold the oldest 70% into a self-verified <state_snapshot>. */
export default standardLoop({
  remember: geminiCompact({ threshold: 0.5, preserve: 0.3 }),
});
