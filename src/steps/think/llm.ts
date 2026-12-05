import type { Step } from "../../core";

/** Ask the model, with tools, on the current view. */
export const llm: Step = async (s, io) => {
  const a = await io.llm({ system: s.system, messages: s.context, tools: true });
  return { ...s, fresh: [...s.fresh, a] };
};
