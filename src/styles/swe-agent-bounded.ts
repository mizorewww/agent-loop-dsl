import { agent } from "../agent";
import { bounded } from "../steps/compaction/bounded";
import { maskObservations } from "../steps/compaction/mask-observations";

const mask = maskObservations({ keepLast: 5 });

// Even the five retained outputs can exceed the window.
export default agent({
  view: bounded(mask, { limit: 0.9, check: "always" }),
});
