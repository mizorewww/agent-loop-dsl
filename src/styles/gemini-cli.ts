import { agent } from "../agent";
import { geminiCompact } from "../steps/compaction/gemini";

/** Gemini CLI: at 50% of the window, fold the oldest 70% into a self-verified <state_snapshot>. */
export default agent({
  remember: geminiCompact({ threshold: 0.5, preserve: 0.3 }),
});
