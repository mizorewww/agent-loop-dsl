import { codexCompact } from "../steps/compaction/codex";
import { standardLoop } from "./standard";

/** Codex: at 90% of the window, keep the real user messages plus a handoff summary. */
export default standardLoop({
  remember: codexCompact({ threshold: 0.9 }),
});
