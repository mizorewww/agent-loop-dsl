import { agent } from "../agent";
import { maskObservations } from "../steps/compaction/mask-observations";

/** SWE-agent: nothing is ever deleted; the model sees only the last 5 tool outputs. */
export default agent({ view: maskObservations({ keepLast: 5 }) });
