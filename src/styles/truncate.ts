import { truncate } from "../steps/compaction/truncate";
import { compactingLoop } from "./pi";

/** No-LLM baseline: at 80% of the window, drop the oldest messages until about half the window is left. */
export default compactingLoop(truncate({ threshold: 0.8, target: 0.5 }));
