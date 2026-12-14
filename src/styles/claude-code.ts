import { agent } from "../agent";
import { claudeCodeCompact } from "../steps/compaction/claude-code";

/** Claude Code: a 9-section summary plus the current contents of recently touched files. */
export default agent({
  remember: claudeCodeCompact({ maxFiles: 5 }),
});
