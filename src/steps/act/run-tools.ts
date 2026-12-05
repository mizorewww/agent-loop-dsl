import type { Act, AssistantMessage, ToolCall, ToolResultMessage } from "../../core/types";
import { toolCalls } from "../../lib/msg";

/** pi-agent-core's wording for calls from a reply that hit the output token limit. */
const truncated = (reply: AssistantMessage) => (c: ToolCall): ToolResultMessage => ({
  role: "toolResult", toolCallId: c.id, toolName: c.name, isError: true, timestamp: reply.timestamp, // deterministic for replay
  content: [{ type: "text", text: `Tool call "${c.name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.` }],
});

/**
 * Run the reply's tool calls through pi (`runToolCall`, via io.tool). Like pi-agent-core: calls run in parallel unless
 * `parallel: false` or one of the called tools declares `executionMode: "sequential"`; a reply cut off by the output
 * limit gets error results instead of running possibly-truncated arguments.
 */
export const runTools = (o: { parallel?: boolean } = {}): Act => async (reply, ctx) => {
  const calls = toolCalls(reply);
  if (reply.stopReason === "length") return calls.map(truncated(reply));
  const tc = { assistant: reply, messages: [...(ctx.context ?? []), reply] };
  const run = (c: ToolCall) => ctx.io.tool(c, tc, ctx.signal);
  const sequential = o.parallel === false
    || calls.some((c) => ctx.io.tools.find((t) => t.name === c.name)?.executionMode === "sequential");
  if (!sequential) return Promise.all(calls.map(run));
  const results: ToolResultMessage[] = [];
  for (const c of calls) results.push(await run(c));
  return results;
};
