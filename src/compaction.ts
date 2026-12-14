import type { AgentMessage, Ctx, Messages, Rewrite } from "./core/types";
import { askInContext, defineCompaction, summarize as summarizeSeparately, type CompactionSpec } from "./lib/compaction";
import { handoffMessage } from "./lib/msg";

const DEFAULT_PROMPT = "Summarize progress, constraints, key decisions and remaining work for the next turn.";

export interface SummaryOptions {
  prompt?: string;
  maxTokens?: number;
  mode?: "in-context" | "standalone";
}

/** Operations are bound to one rewrite. Each result can go straight into the new history. */
export interface CompactionContext {
  window: number;
  turn: number;
  overflow: boolean;
  summarize(messages: Messages, options?: SummaryOptions): Promise<AgentMessage>;
  readFile(path: string, options?: { maxChars?: number }): Promise<AgentMessage | undefined>;
  note(text: string, kind?: string): AgentMessage;
}

function operations(name: string, history: Messages, ctx: Ctx): CompactionContext {
  // Stamp against the full input, even if the model only sees an older prefix.
  const note = (text: string, kind = name) => handoffMessage(kind, text, history);
  return {
    window: ctx.window,
    turn: ctx.turn,
    overflow: ctx.overflow ?? false,
    note,
    async summarize(messages, { prompt = DEFAULT_PROMPT, maxTokens, mode = "in-context" } = {}) {
      const ask = mode === "standalone" ? summarizeSeparately : askInContext;
      const text = await ask(messages, prompt, ctx, { maxTokens });
      return note(text);
    },
    async readFile(path, { maxChars } = {}) {
      const text = await ctx.io.readFile(path, ctx.signal);
      if (text === undefined) return undefined;
      return note(`File: ${path}\n${text.slice(0, maxChars)}`, `${name}-file`);
    },
  };
}

export interface CompactionPolicy extends Omit<CompactionSpec, "rewrite"> {
  rewrite(history: Messages, context: CompactionContext): Messages | Promise<Messages>;
}

/** Reuse the same triggers, diagnostics, recovery and accounting as a low-level rewrite. */
export function compaction({ rewrite, ...spec }: CompactionPolicy): Rewrite {
  return defineCompaction({
    ...spec,
    rewrite: (history, ctx) => rewrite(history, operations(spec.name, history, ctx)),
  });
}
