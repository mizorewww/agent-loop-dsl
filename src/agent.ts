/** `agent(spec)`: optional role-based shorthand for a coding agent; a style states only what differs. */
import type { Act, Program, Rewrite, Stop, Think } from "./core/types";
import { loop } from "./loop";
import { chain, CODING_AGENT, makeContext, type OneOrMany, type SessionOptions } from "./session";
import { llm } from "./steps/think/llm";
import { runTools } from "./steps/act/run-tools";
import { noToolCalls } from "./steps/stop/no-tool-calls";

export { CODING_AGENT };

export interface AgentSpec extends SessionOptions {
  init?: OneOrMany<Rewrite>;     // before the first turn
  think?: Think;                 // default: llm (with tools)
  act?: Act;                     // default: runTools() (pi's runToolCall)
  stop?: Stop;                   // default: noToolCalls
}

/** Pass a function to get fresh per-run state in closures: `agent(() => { let plan = ""; return {...} })`. */
export function agent(spec: AgentSpec | (() => AgentSpec)): Program {
  return async (task, run) => {
    const policy = typeof spec === "function" ? spec() : spec;
    const ctx = makeContext(task, run, policy);
    const history = await chain(policy.init, "init")([ctx.task], ctx);
    const remember = chain(policy.remember, "remember");
    return loop({
      view: chain(policy.view, "view"),
      think: policy.think ?? llm,
      act: policy.act ?? runTools(),
      stop: policy.stop ?? noToolCalls,
      remember: run.remember ? run.remember(remember) : remember,
    }, history, ctx);
  };
}
