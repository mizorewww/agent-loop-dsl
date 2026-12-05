import { agent } from "../agent";
import { openhandsCompact } from "../steps/compaction/openhands";

/** OpenHands: keep the first 4 messages and a tail, summarize the middle. */
export default agent({ remember: openhandsCompact({ maxSize: 80, keepFirst: 4 }) });
