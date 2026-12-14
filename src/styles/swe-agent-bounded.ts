import { bounded } from "../steps/compaction/bounded";
import { maskObservations } from "../steps/compaction/mask-observations";
import { standardLoop } from "./standard";

const mask = maskObservations({ keepLast: 5 });

// Even the five retained outputs can exceed the window.
export default standardLoop({
  view: bounded(mask, { limit: 0.9, check: "always" }),
});
