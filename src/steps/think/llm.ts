import type { Think } from "../../core/types";

/** Ask the model, with tools, on this turn's view. */
export const llm: Think = (context, ctx) =>
  ctx.io.llm({ system: ctx.system, messages: context, tools: true }, ctx.signal);
