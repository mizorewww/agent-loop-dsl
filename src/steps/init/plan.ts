import type { Step } from "../../core";
import { textOf, user } from "../../lib/msg";

/** Plan-and-execute: ask for a numbered plan (no tools) before the loop; stored in mem.plan. */
export const plan: Step = async (s, io) => {
  const a = await io.llm({ system: s.system, messages: [...s.messages, user("Before acting, write a short numbered plan. Do not call tools.")] });
  return { ...s, mem: { ...s.mem, plan: textOf(a) } };
};
