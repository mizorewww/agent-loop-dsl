import { pipe } from "../core";
import { agent } from "../loop";
import { systemPrompt } from "../steps/init/system-prompt";
import { identity } from "../steps/view/identity";
import { llm } from "../steps/think/llm";
import { runTools } from "../steps/act/run-tools";
import { append } from "../steps/remember/append";
import { openhandsCompact } from "../steps/remember/openhands-compact";
import { noToolCalls } from "../steps/next/no-tool-calls";

export default agent({
  init: systemPrompt(),
  view: identity,
  think: llm,
  act: runTools(),
  remember: pipe(append, openhandsCompact()),
  next: noToolCalls,
});
