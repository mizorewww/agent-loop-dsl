import { pipe } from "../core";
import { agent } from "../loop";
import { systemPrompt } from "../steps/init/system-prompt";
import { plan } from "../steps/init/plan";
import { maskObservations } from "../steps/view/mask-observations";
import { showPlan } from "../steps/view/show-plan";
import { llm } from "../steps/think/llm";
import { runTools } from "../steps/act/run-tools";
import { append } from "../steps/remember/append";
import { piCompact } from "../steps/remember/pi-compact";
import { reflectOnErrors } from "../steps/remember/reflect-on-errors";
import { noToolCalls } from "../steps/next/no-tool-calls";

/** Plan first; pin the plan in view; mask old outputs; pi-compact; nudge after 3 errors in a row. */
export default agent({
  init: pipe(systemPrompt(), plan),
  view: pipe(maskObservations(8), showPlan),
  think: llm,
  act: runTools(),
  remember: pipe(append, piCompact(), reflectOnErrors(3)),
  next: noToolCalls,
});
