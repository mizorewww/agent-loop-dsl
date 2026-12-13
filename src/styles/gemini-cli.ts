import { geminiCompact } from "../steps/compaction/gemini";
import { compactingLoop } from "./pi";

/** Gemini CLI: at 50% of the window, fold the oldest 70% into a self-verified <state_snapshot>. */
export default compactingLoop(geminiCompact({ threshold: 0.5, preserve: 0.3 }));
