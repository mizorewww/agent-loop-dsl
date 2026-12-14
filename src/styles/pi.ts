import type { Rewrite, Toolset } from "../core/types";
import { piCompact } from "../steps/compaction/pi";
import { standardLoop } from "./standard";

/** pi: near the window limit, summarize everything but the newest ~20k tokens. */
export default standardLoop({
  remember: piCompact(),
});

/** Compatibility for direct imports of this style helper. */
export function compactingLoop(remember: Rewrite, options?: { tools?: Toolset }) {
  return standardLoop({ remember, tools: options?.tools });
}
