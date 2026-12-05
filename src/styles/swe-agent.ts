import { agent } from "../loop";
import { systemPrompt } from "../steps/init/system-prompt";
import { maskObservations } from "../steps/view/mask-observations";
import { llm } from "../steps/think/llm";
import { runTools } from "../steps/act/run-tools";
import { append } from "../steps/remember/append";
import { noToolCalls } from "../steps/next/no-tool-calls";

/** SWE-agent: non-destructive only — the transcript grows, the view hides all but the last 5 observations. */
export default agent({
  init: systemPrompt(),
  view: maskObservations(5),
  think: llm,
  act: runTools(),
  remember: append,
  next: noToolCalls,
});
