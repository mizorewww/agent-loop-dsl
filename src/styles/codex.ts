import { agent } from "../agent";
import { codexCompact } from "../steps/compaction/codex";

/** Codex: at 90% of the window, keep the real user messages plus a handoff summary. */
export default agent({
  remember: codexCompact({ threshold: 0.9 }),
});
