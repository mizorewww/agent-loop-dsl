import type { Step, ToolResultMessage } from "../../core";
import { lastAssistant, toolCalls } from "../../lib/msg";

/** Execute the tool calls of this turn's assistant message (sequentially by default). */
export const runTools = (opts: { parallel?: boolean } = {}): Step => async (s, io) => {
  const calls = toolCalls(lastAssistant(s.fresh));
  let results: ToolResultMessage[] = [];
  if (opts.parallel) results = await Promise.all(calls.map((c) => io.tool(c)));
  else for (const c of calls) results.push(await io.tool(c));
  return { ...s, fresh: [...s.fresh, ...results] };
};
