import { agent } from "../agent";

/** No compaction: the plain loop keeps every message. The reference arm for compaction experiments (run it with a
 *  window large enough that the task never overflows). */
export default agent({});
