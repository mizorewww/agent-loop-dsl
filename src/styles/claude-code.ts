import { claudeCodeCompact } from "../steps/compaction/claude-code";
import { compactingLoop } from "./pi";

/** Claude Code: a 9-section summary plus the current contents of recently touched files. */
export default compactingLoop(claudeCodeCompact({ maxFiles: 5 }));
