import type { Rewrite, Toolset } from "../core/types";
import { maskObservations } from "../steps/compaction/mask-observations";
import { standardLoop } from "./standard";

/** Mask all but the five newest tool results in the model input. Keep the originals in history. */
export default standardLoop({
  view: maskObservations({ keepLast: 5 }),
});

/** Compatibility for direct imports of this style helper. */
export function viewLoop(view: Rewrite, options?: { tools?: Toolset }) {
  return standardLoop({ view, tools: options?.tools });
}
