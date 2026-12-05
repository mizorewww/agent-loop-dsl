import type { Cond, Step } from "./types";

export const id: Step = async (s) => s;

export const pipe = (...steps: Step[]): Step => async (s, io) => {
  for (const f of steps) s = await f(s, io);
  return s;
};

export const when = (cond: Cond, then: Step, otherwise: Step = id): Step =>
  async (s, io) => (cond(s, io) ? then(s, io) : otherwise(s, io));

/** No bound needed: termination is guaranteed by fuel in run(). */
export const loop = (body: Step): Step => async (s, io) => {
  while (!s.done) s = await body(s, io);
  return s;
};

/** Pick a step by a key computed from state. */
export const branch = (pick: (s: Parameters<Step>[0]) => string, cases: Record<string, Step>): Step =>
  async (s, io) => (cases[pick(s)] ?? id)(s, io);
