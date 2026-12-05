import { compaction, over } from "../../lib/compaction";
import { piCutPoint, piSummary, summaryMessage } from "../../pi";

/** pi: when tokens > window − reserve, keep the most recent ~keepRecent tokens (pi's findCutPoint) and replace
 *  everything before with pi's structured checkpoint summary (pi's generateSummary, updated incrementally).
 *  Defaults are pi's (16384 / 20000), scaled down for windows < 64k. */
export const piCompact = (o: { reserve?: number; keepRecent?: number } = {}) => {
  const reserve = (w: number) => o.reserve ?? Math.min(16_384, w / 4);
  const keep = (w: number) => o.keepRecent ?? Math.min(20_000, (w - reserve(w)) / 2);
  return compaction("pi", over((w) => w - reserve(w)), async (s, io) => {
    const cut = piCutPoint(s.messages, keep(io.window));
    const head = s.messages.slice(0, cut).filter((m) => m.role !== "compactionSummary");
    if (head.length === 0) return s;
    const summary = await piSummary(io, head, s.mem.piSummary as string | undefined);
    const messages = [summaryMessage(summary, io.tokens(s.messages)), ...s.messages.slice(cut)];
    return { ...s, messages, mem: { ...s.mem, piSummary: summary } };
  });
};
