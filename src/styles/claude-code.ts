import { claudeCodeCompact } from "../steps/compaction/claude-code";
import { standardLoop } from "./standard";

/** Claude Code: a 9-section summary plus the current contents of recently touched files. */
export default standardLoop({
  remember: claudeCodeCompact({ maxFiles: 5 }),
});
