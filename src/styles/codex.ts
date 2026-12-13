import { codexCompact } from "../steps/compaction/codex";
import { compactingLoop } from "./pi";

/** Codex: at 90% of the window, keep the real user messages plus a handoff summary. */
export default compactingLoop(codexCompact({ threshold: 0.9 }));
