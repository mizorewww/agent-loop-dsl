import { compact, DEFAULT_COMPACTION_SETTINGS, type FileOperations } from "@earendil-works/pi-coding-agent";
import type { Ctx, Messages } from "../../core/types";
import {
  cutPoint, defineCompaction, extractXmlTag, remainingTokensBelow, summarizerStream, tokens,
} from "../../lib/compaction";
import { fileOps as namedFiles, stampAfter, toolCalls } from "../../lib/msg";

interface PiOptions {
  reserve?: number;
  keepRecent?: number;
}

/** Scale Pi's defaults down for small windows. */
function settings(window: number, options: PiOptions) {
  const reserveTokens = options.reserve ?? Math.min(DEFAULT_COMPACTION_SETTINGS.reserveTokens, window / 4);
  const recentBudget = (window - reserveTokens) / 2;
  const keepRecentTokens = options.keepRecent ?? Math.min(DEFAULT_COMPACTION_SETTINGS.keepRecentTokens, recentBudget);
  return { enabled: true, reserveTokens, keepRecentTokens };
}

/** Carry the previous summary's file lists into the next summary. */
function fileOps(history: Messages, previousSummary = ""): FileOperations {
  const lines = (tag: string) => (extractXmlTag(previousSummary, tag) ?? "").split("\n").filter(Boolean);
  const ops: FileOperations = {
    read: new Set(lines("read-files")),
    written: new Set(),
    edited: new Set(lines("modified-files")),
  };
  for (const { tool, path } of history.flatMap((m) => toolCalls(m)).flatMap(namedFiles)) {
    if (tool === "read") ops.read.add(path);
    else if (tool === "write") ops.written.add(path);
    else ops.edited.add(path);
  }
  return ops;
}

async function updateSummary(history: Messages, ctx: Ctx, options: PiOptions): Promise<Messages> {
  const config = settings(ctx.window, options);
  const previous = history[0]?.role === "compactionSummary" ? history[0] : undefined;
  const body = previous ? history.slice(1) : history;
  const cut = cutPoint(body, config.keepRecentTokens);
  const keep = cut.firstKeptEntryIndex;
  if (keep === 0) return history;

  // Pi summarizes a partially retained turn separately from earlier complete turns.
  const split = cut.isSplitTurn && cut.turnStartIndex >= 0;
  const preparation = {
    firstKeptEntryId: cut.entries[keep]!.id,
    messagesToSummarize: body.slice(0, split ? cut.turnStartIndex : keep),
    turnPrefixMessages: split ? body.slice(cut.turnStartIndex, keep) : [],
    isSplitTurn: split,
    tokensBefore: tokens(history),
    previousSummary: previous?.summary,
    fileOps: fileOps(body.slice(0, keep), previous?.summary),
    settings: config,
  };
  const result = await compact(
    preparation, ctx.io.model, undefined, undefined, undefined, ctx.signal, undefined, summarizerStream(ctx),
  );
  const summary = {
    role: "compactionSummary" as const,
    summary: result.summary,
    tokensBefore: result.tokensBefore,
    timestamp: stampAfter(history),
  };
  return [summary, ...body.slice(keep)];
}

export function piCompact(options: PiOptions = {}) {
  return defineCompaction({
    name: "pi",
    when: remainingTokensBelow((window) => settings(window, options).reserveTokens),
    rewrite: (history, ctx) => updateSummary(history, ctx, options),
  });
}
