import { isContextOverflow } from "./core/overflow";
import type { Act, Ctx, Messages, Result, Rewrite, Stop, Think } from "./core/types";
import { createOverflowGuard } from "./session";

export interface Roles { view: Rewrite; think: Think; act: Act; stop: Stop; remember: Rewrite }

/** Role-based agent loop shorthand. Returns on `stop` ("completed") or unrecoverable context overflow
 *  ("context_overflow"); world I/O calls are bounded by `io`'s fuel (throwing `OutOfFuel`). */
export async function loop(r: Roles, messages: Messages, ctx: Ctx): Promise<Result> {
  const overflow = createOverflowGuard();
  for (let turn = 1; ; turn++) {
    ctx.turn = turn;
    const context = await r.view(messages, ctx);
    const reply = await r.think(context, ctx);

    if (isContextOverflow(reply, ctx.io)) {
      // Too big for the real model: compact instead of retrying; give up if that does not shrink (messages measured
      // alike on both sides, never usage-anchored) or keeps overflowing.
      const compacted = await overflow.tryCompact(messages, () => r.remember(messages, { ...ctx, overflow: true }));
      if (!compacted) return { messages, turns: turn, reason: "context_overflow" };
      messages = compacted;
      continue;
    }

    overflow.reset();
    const results = await r.act(reply, { ...ctx, context });
    messages = [...messages, reply, ...results];
    ctx.io.emit({ type: "turn", turn, reply, results });

    if (r.stop({ reply, results, messages, turn })) return { messages, turns: turn, reason: "completed" };
    messages = await r.remember(messages, ctx);
  }
}
