import {
  compact, DEFAULT_COMPACTION_SETTINGS, shouldCompact, type FileOperations,
} from "@earendil-works/pi-coding-agent";
import type { Messages } from "../../core/types";
import { cutPoint, defineCompaction, extractXmlTag, summarizerStream, tokens } from "../../lib/compaction";
import { fileOps as namedFiles, stampAfter, toolCalls } from "../../lib/msg";

type CompactionSettings = Parameters<typeof shouldCompact>[2];

/** pi's defaults (reserve 16384, keep 20000), scaled down for small windows. */
function settings(window: number, o: { reserve?: number; keepRecent?: number }): CompactionSettings {
  const reserveTokens = o.reserve ?? Math.min(DEFAULT_COMPACTION_SETTINGS.reserveTokens, window / 4);
  const keepRecentTokens = o.keepRecent ?? Math.min(DEFAULT_COMPACTION_SETTINGS.keepRecentTokens, (window - reserveTokens) / 2);
  return { enabled: true, reserveTokens, keepRecentTokens };
}

/** The read / modified file lists pi appends to its summary, carried over from the previous summary's lists. */
function fileOps(msgs: Messages, previousSummary = ""): FileOperations {
  const lines = (tag: string) => (extractXmlTag(previousSummary, tag) ?? "").split("\n").filter(Boolean);
  const ops: FileOperations = { read: new Set(lines("read-files")), written: new Set(), edited: new Set(lines("modified-files")) };
  for (const { tool, path } of msgs.flatMap((m) => toolCalls(m)).flatMap(namedFiles)) {
    if (tool === "read") ops.read.add(path);
    else if (tool === "write") ops.written.add(path);
    else ops.edited.add(path);
  }
  return ops;
}

/**
 * pi: when tokens > window − reserve (pi's `shouldCompact`), keep the newest ~keepRecent tokens from pi's
 * `findCutPoint` and replace everything before with pi's own `compact()` summary: incremental update of the previous
 * summary, separate turn-prefix summary for a split turn, read/modified file lists.
 */
export const piCompact = (o: { reserve?: number; keepRecent?: number } = {}) => defineCompaction({
  name: "pi",
  when: (msgs, ctx) => shouldCompact(tokens(msgs), ctx.window, settings(ctx.window, o)),
  trigger: (ctx) => ctx.window - settings(ctx.window, o).reserveTokens,
  async rewrite(msgs, ctx) {
    const s = settings(ctx.window, o);
    const previous = msgs[0]?.role === "compactionSummary" ? msgs[0] : undefined;
    const body = previous ? msgs.slice(1) : msgs;
    const cut = cutPoint(body, s.keepRecentTokens);
    const keep = cut.firstKeptEntryIndex;
    if (keep === 0) return msgs;
    const split = cut.isSplitTurn && cut.turnStartIndex >= 0;
    const result = await compact({
      firstKeptEntryId: cut.entries[keep]!.id,
      messagesToSummarize: body.slice(0, split ? cut.turnStartIndex : keep),
      turnPrefixMessages: split ? body.slice(cut.turnStartIndex, keep) : [],
      isSplitTurn: split,
      tokensBefore: tokens(msgs),
      previousSummary: previous?.summary,
      fileOps: fileOps(body.slice(0, keep), previous?.summary),
      settings: s,
    }, ctx.io.model, undefined, undefined, undefined, ctx.signal, undefined, summarizerStream(ctx));
    const summary = { role: "compactionSummary" as const, summary: result.summary, tokensBefore: result.tokensBefore, timestamp: stampAfter(msgs) };
    return [summary, ...body.slice(keep)];
  },
});
