import { isContextOverflow } from "./core/overflow";
import type { Act, Ctx, Messages, Result, Rewrite, Stop, Think } from "./core/types";
import { createOverflowGuard } from "./session";

export interface Roles {
  view: Rewrite;
  think: Think;
  act: Act;
  stop: Stop;
  remember: Rewrite;
}

export async function loop(roles: Roles, history: Messages, ctx: Ctx): Promise<Result> {
  const { view, think, act, stop, remember } = roles;
  const overflow = createOverflowGuard();

  for (let turn = 1; ; turn++) {
    ctx.turn = turn;
    const context = await view(history, ctx);
    const reply = await think(context, ctx);

    if (isContextOverflow(reply, ctx.io)) {
      const smaller = await overflow.tryCompact(history, () => remember(history, { ...ctx, overflow: true }));
      if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
      history = smaller;
      continue;
    }

    overflow.reset();
    const results = await act(reply, { ...ctx, context });
    history = [...history, reply, ...results];
    ctx.io.emit({ type: "turn", turn, reply, results });

    if (stop({ reply, results, messages: history, turn })) {
      return { messages: history, turns: turn, reason: "completed" };
    }

    history = await remember(history, ctx);
  }
}
