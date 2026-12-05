/** `agent(spec)`: a coding agent with defaults for every role; a style states only what differs. */
import type { Act, Ctx, Messages, Phase, Program, Rewrite, Stop, Think, Toolset } from "./core/types";
import { loop } from "./loop";
import { user } from "./lib/msg";
import { llm } from "./steps/think/llm";
import { runTools } from "./steps/act/run-tools";
import { noToolCalls } from "./steps/stop/no-tool-calls";
import { direct } from "./steps/tools/direct";

export const CODING_AGENT = `You are an autonomous coding agent working in a terminal. Use the tools (bash, read, edit, write) to inspect the repository, make changes, and verify them by running code or tests. Work until the task is fully done, then reply with a short summary and no tool calls. Never ask the user questions.`;

type OneOrMany<T> = T | T[];

export interface AgentSpec {
  system?: string;   // default: CODING_AGENT
  window?: number;   // context window for compaction triggers; --window overrides; default: the model's
  tools?: Toolset;   // tool exposure: direct (default) or codemode({ mode }); --tools overrides
  init?: OneOrMany<Rewrite>;     // before the first turn
  view?: OneOrMany<Rewrite>;     // projection: what the model sees this turn (default: everything)
  think?: Think;                 // default: llm (with tools)
  act?: Act;                     // default: runTools() (pi's runToolCall)
  stop?: Stop;                   // default: noToolCalls
  remember?: OneOrMany<Rewrite>; // destructive rewrite after a turn that did not stop (default: keep everything)
}

/** Run rewrites left to right, each seeing the previous one's output, all tagged with their phase. */
const chain = (rs: OneOrMany<Rewrite> | undefined, phase: Phase): Rewrite => async (msgs, ctx) => {
  for (const r of [rs ?? []].flat()) msgs = await r(msgs, { ...ctx, phase });
  return msgs;
};

/** Pass a function to get fresh per-run state in closures: `agent(() => { let plan = ""; return {...} })`. */
export function agent(spec: AgentSpec | (() => AgentSpec)): Program {
  return async (task, run) => {
    const s = typeof spec === "function" ? spec() : spec;
    const tools = run.tools ?? s.tools ?? direct;
    const ctx: Ctx = {
      io: run.io, tools, system: [s.system ?? CODING_AGENT, tools.guidelines].filter(Boolean).join("\n\n"),
      window: run.window ?? s.window ?? run.io.model.contextWindow,
      turn: 0, signal: run.signal,
    };
    ctx.task = user(task);
    const messages: Messages = await chain(s.init, "init")([ctx.task], ctx);
    const remember = chain(s.remember, "remember");
    return loop({
      view: chain(s.view, "view"),
      think: s.think ?? llm,
      act: s.act ?? runTools(),
      stop: s.stop ?? noToolCalls,
      remember: run.remember ? run.remember(remember) : remember,
    }, messages, ctx);
  };
}
