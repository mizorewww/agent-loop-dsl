import { isContextOverflow } from "@earendil-works/pi-ai";
import type { Act, Ctx, Messages, Result, Rewrite, Stop, Think } from "./core/types";
import { messageTokens } from "./lib/compaction";

export interface Roles { view: Rewrite; think: Think; act: Act; stop: Stop; remember: Rewrite }

/** The agent loop. Fuel (in the IO) bounds it; there is no other exit besides `stop`. */
export async function loop(r: Roles, messages: Messages, ctx: Ctx): Promise<Result> {
  let overflows = 0;
  for (let turn = 1; ; turn++) {
    ctx.turn = turn;
    const context = await r.view(messages, ctx);
    const reply = await r.think(context, ctx);

    if (isContextOverflow(reply, ctx.io.model.contextWindow)) {
      // Too big for the real model: compact instead of retrying; give up if that does not shrink (messages measured
      // alike on both sides, never usage-anchored) or keeps overflowing.
      const compacted = await r.remember(messages, { ...ctx, overflow: true });
      if (++overflows > 2 || messageTokens(compacted) >= messageTokens(messages)) return { messages, turns: turn, reason: "context_overflow" };
      messages = compacted;
      continue;
    }

    overflows = 0;
    const results = await r.act(reply, { ...ctx, context });
    messages = [...messages, reply, ...results];
    ctx.io.emit({ type: "turn", turn, reply, results });

    if (r.stop({ reply, results, messages, turn })) return { messages, turns: turn, reason: "completed" };
    messages = await r.remember(messages, ctx);
  }
}
