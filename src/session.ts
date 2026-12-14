/** Imperative session for writing Program loops directly, without callbacks or hidden mutable history. */
import { isContextOverflow } from "./core/overflow";
import type { AgentMessage, AssistantMessage, Ctx, Messages, Phase, Rewrite, Run, ToolResultMessage, Toolset } from "./core/types";
import { askInContext, messageTokens } from "./lib/compaction";
import { user } from "./lib/msg";
import { runTools } from "./steps/act/run-tools";
import { llm } from "./steps/think/llm";
import { direct } from "./steps/tools/direct";

export const CODING_AGENT = `You are an autonomous coding agent working in a terminal. Use the tools (bash, read, edit, write) to inspect the repository, make changes, and verify them by running code or tests. Work until the task is fully done, then reply with a short summary and no tool calls. Never ask the user questions.`;

export type OneOrMany<T> = T | T[];
export interface SessionOptions {
  system?: string;
  tools?: Toolset;
  window?: number;
  /** Default projection used by view(). */
  view?: OneOrMany<Rewrite>;
  /** Default history policy shared by remember() and recover(). */
  remember?: OneOrMany<Rewrite>;
}

/** Run rewrites left to right, each seeing the previous one's output, all tagged with their phase. */
export function chain(rewrites: OneOrMany<Rewrite> = [], phase: Phase): Rewrite {
  const steps = Array.isArray(rewrites) ? rewrites : [rewrites];
  return async (messages, ctx) => {
    for (const step of steps) messages = await step(messages, { ...ctx, phase });
    return messages;
  };
}

/** Build the per-run Ctx with defaults, run overrides (`tools`, `window`, `signal`), and pinned `task`. */
export function makeContext(task: string, run: Run, options: SessionOptions = {}): Ctx & { task: AgentMessage } {
  const tools = run.tools ?? options.tools ?? direct;
  return {
    io: run.io,
    tools,
    system: [options.system ?? CODING_AGENT, tools.guidelines].filter(Boolean).join("\n\n"),
    window: run.window ?? options.window ?? run.io.model.contextWindow,
    turn: 0,
    task: user(task),
    signal: run.signal,
  };
}

/** Shared consecutive-overflow accounting: recover at most 2 times in a row, and only if messageTokens strictly shrinks. */
export function createOverflowGuard() {
  let overflows = 0;
  return {
    reset() { overflows = 0; },
    async tryCompact(messages: Messages, compact: () => Messages | Promise<Messages>): Promise<Messages | undefined> {
      if (++overflows > 2) return undefined;
      const smaller = await compact();
      return messageTokens(smaller) < messageTokens(messages) ? smaller : undefined;
    },
  };
}

/** Create a fresh per-run session from (task, run, options?), honoring run overrides (tools, window, remember). */
export function start(task: string, run: Run, options?: SessionOptions) {
  const ctx = makeContext(task, run, options);
  const overflow = createOverflowGuard();
  // Reuse the CLI wrapper across normal turns and retries when the caller reuses the same policy.
  let cached: { input: OneOrMany<Rewrite> | undefined; wrapped: Rewrite } | undefined;
  function historyPolicy(rewrites?: OneOrMany<Rewrite>): Rewrite {
    if (cached && cached.input === rewrites) return cached.wrapped;
    const base = chain(rewrites, "remember");
    const wrapped = run.remember ? run.remember(base) : base;
    cached = { input: rewrites, wrapped };
    return wrapped;
  }

  return {
    task: ctx.task,
    ask(history: Messages, prompt: string): Promise<string> {
      return askInContext(history, prompt, { ...ctx, phase: "init" });
    },
    async view(history: Messages, turn: number, rewrites = options?.view): Promise<Messages> {
      return chain(rewrites, "view")(history, { ...ctx, turn });
    },
    /** Ask the model without committing a turn. You can sample multiple replies before choosing one. */
    query(context: Messages): Promise<AssistantMessage> {
      return llm([...context], ctx);
    },
    isOverflow(reply: AssistantMessage): boolean {
      return isContextOverflow(reply, run.io);
    },
    /** Execute the chosen reply against its input and record the turn, including a final text-only reply. */
    async execute(reply: AssistantMessage, context: Messages, turn: number, options?: { parallel?: boolean }): Promise<ToolResultMessage[]> {
      overflow.reset();
      const results = await runTools(options)(reply, { ...ctx, turn, context });
      run.io.emit({ type: "turn", turn, reply, results });
      return results;
    },
    async remember(history: Messages, turn: number, rewrites = options?.remember): Promise<Messages> {
      return historyPolicy(rewrites)(history, { ...ctx, turn, phase: "remember" });
    },
    recover(history: Messages, turn: number, rewrites = options?.remember): Promise<Messages | undefined> {
      const compact = historyPolicy(rewrites);
      return overflow.tryCompact(history, () => compact(history, { ...ctx, turn, phase: "remember", overflow: true }));
    },
  };
}

export type Session = ReturnType<typeof start>;
