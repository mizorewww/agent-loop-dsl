import { id, loop, pipe } from "./core";
import type { Roles, Step } from "./core";

/** One turn = view → think → act → remember → next. */
export const turn = (r: Roles): Step => async (s, io) => {
  const t = await pipe(r.view, r.think, r.act, r.remember, r.next)({ ...s, context: s.messages, fresh: [] }, io);
  return { ...t, turn: t.turn + 1 };
};

/** An agent = init, then turns until `done`. */
export const agent = (r: Roles): Step => pipe(r.init ?? id, loop(turn(r)));
