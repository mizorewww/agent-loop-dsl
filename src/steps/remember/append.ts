import type { Step } from "../../core";

/** Move this turn's messages into the transcript (`fresh` stays readable until the next turn). */
export const append: Step = async (s) => ({ ...s, messages: [...s.messages, ...s.fresh] });
