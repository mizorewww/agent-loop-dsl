import { agent } from "../agent";
import { maskObservations } from "../steps/compaction/mask-observations";

/** Mask all but the five newest tool results in the model input. Keep the originals in history. */
export default agent({
  view: maskObservations({ keepLast: 5 }),
});
