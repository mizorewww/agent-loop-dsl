import type { Act, AssistantMessage, ToolCall, ToolResultMessage } from "../../core/types";
import { toolCalls } from "../../lib/msg";

/** pi-agent-core's wording for calls from a reply that hit the output token limit. */
const truncated = (reply: AssistantMessage) => (c: ToolCall): ToolResultMessage => ({
  role: "toolResult", toolCallId: c.id, toolName: c.name, isError: true, timestamp: reply.timestamp, // deterministic for replay
  content: [{ type: "text", text: `Tool call "${c.name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.` }],
});

/** pi-agent-core's wording for a call to a tool the model was not offered (agent-loop.ts). */
const notFound = (reply: AssistantMessage) => (c: ToolCall): ToolResultMessage => ({
  role: "toolResult", toolCallId: c.id, toolName: c.name, isError: true, timestamp: reply.timestamp,
  content: [{ type: "text", text: `Tool ${c.name} not found` }],
});

/**
 * Run the reply's tool calls: world tools through pi (`runToolCall`, via io.tool), the style's local tools (codemode)
 * in the program. Like pi-agent-core: calls run in parallel unless `parallel: false` or one of the called tools declares
 * `executionMode: "sequential"`; local tools always run one at a time, so their nested calls replay in order. A reply
 * cut off by the output limit gets error results instead of running possibly-truncated arguments. A call to a tool the
 * style did not declare (e.g. `bash` under codemode "only") fails like an unknown tool in pi.
 */
export const runTools = (o: { parallel?: boolean } = {}): Act => async (reply, ctx) => {
  const calls = toolCalls(reply);
  if (reply.stopReason === "length") return calls.map(truncated(reply));
  const tc = { assistant: reply, messages: [...(ctx.context ?? []), reply] };
  const local = ctx.tools.local ?? {};
  const declared = new Set(ctx.tools.declare(ctx.io.tools).map((t) => t.name));
  const run = async (c: ToolCall): Promise<ToolResultMessage> =>
    !declared.has(c.name) ? notFound(reply)(c) : local[c.name]?.(c, reply, ctx) ?? ctx.io.tool(c, tc, ctx.signal);
  const sequential = o.parallel === false || calls.some((c) => local[c.name]
    || ctx.io.tools.find((t) => t.name === c.name)?.executionMode === "sequential");
  if (!sequential) return Promise.all(calls.map(run));
  const results: ToolResultMessage[] = [];
  for (const c of calls) results.push(await run(c));
  return results;
};
