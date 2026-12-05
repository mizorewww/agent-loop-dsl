import type { Think } from "../../core/types";

/** Ask the model on this turn's view, offering the tools the style exposes. */
export const llm: Think = (context, ctx) =>
  ctx.io.llm({ system: ctx.system, messages: context, tools: ctx.tools.declare(ctx.io.tools) }, ctx.signal);
