import { agent } from "../agent";
import { truncate } from "../steps/compaction/truncate";

/** No-LLM baseline: at 80% of the window, drop the oldest messages until about half the window is left. */
export default agent({
  remember: truncate({ threshold: 0.8, target: 0.5 }),
});
