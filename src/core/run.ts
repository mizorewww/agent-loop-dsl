import { contentText } from "@earendil-works/pi-ai";
import type { Event, IO, ToolResultMessage, World } from "./types";

export class OutOfFuel extends Error {}

export type IOLog = { kind: "llm" | "tool" | "read" | "script"; req: unknown; res: unknown }[];

/** Requests are compared without timestamps, so a replay matches a run made at another time. */
const key = (x: unknown) => JSON.stringify(x, (k, v) => (k === "timestamp" ? undefined : v));

/**
 * Wrap the world with fuel, recording, replay and typed events.
 * - Every call burns one unit of fuel, so every program terminates.
 * - A replay serves recorded results while requests match, then goes live.
 * - Each call reserves its log slot when it starts, so parallel tool calls replay in a stable order.
 * - llm/tool/read/script events are emitted for live and replayed calls alike, so stats match.
 * - A script (codemode) is one recorded step around its nested calls. A replay re-runs it, so its nested calls are
 *   served from the log in order, then returns the recorded result (the script's own output may not be deterministic).
 */
export function guard(world: World, o: { fuel: number; emit?: (e: Event) => void; record?: IOLog; replay?: IOLog }) {
  let fuel = o.fuel, cursor = 0, replaying = !!o.replay;
  const emit = o.emit ?? (() => {});

  async function call<T>(kind: IOLog[number]["kind"], req: unknown, live: () => Promise<T>): Promise<{ res: T; replayed: boolean }> {
    if (--fuel < 0) throw new OutOfFuel(`fuel exhausted (${o.fuel})`);
    const entry = { kind, req, res: undefined as unknown };
    o.record?.push(entry);
    const recorded = replaying ? o.replay![cursor] : undefined;
    if (recorded && recorded.kind === kind && key(recorded.req) === key(req)) {
      cursor++;
      entry.res = recorded.res;
      return { res: recorded.res as T, replayed: true };
    }
    replaying = false;
    entry.res = await live();
    return { res: entry.res as T, replayed: false };
  }

  const io: IO & { fuelLeft(): number } = {
    model: world.model,
    tools: world.tools,
    emit,
    async llm(req, signal) {
      const { res, replayed } = await call("llm", req, () => world.llm(req, signal));
      emit({ type: "llm", req, res, replayed });
      return res;
    },
    async tool(c, ctx, signal) {
      const { res, replayed } = await call("tool", c, () => world.tool(c, ctx, signal));
      emit({ type: "tool", call: c, res, replayed, ...(ctx.parent ? { parent: ctx.parent } : {}) });
      return res;
    },
    async script(c, run) {
      if (--fuel < 0) throw new OutOfFuel(`fuel exhausted (${o.fuel})`);
      const entry = { kind: "script" as const, req: c, res: undefined as unknown };
      o.record?.push(entry);
      const recorded = replaying ? o.replay![cursor] : undefined;
      const matched = !!recorded && recorded.kind === "script" && key(recorded.req) === key(c);
      if (matched) cursor++; else replaying = false;
      const live = await run();
      const replayed = matched && replaying; // still on the log after the nested calls
      const res = (replayed ? recorded!.res : live) as ToolResultMessage;
      entry.res = res;
      emit({ type: "script", call: c, res, replayed });
      return res;
    },
    async readFile(path, signal) {
      const { res, replayed } = await call("read", path, () => world.readFile(path, signal));
      emit({ type: "read", path, res, replayed });
      return res;
    },
    fuelLeft: () => Math.max(fuel, 0),
  };
  return io;
}

/** Totals over the event stream (what summary.json reports). */
export function tally() {
  const s = {
    /** The largest prompt the provider reported (input + cache read/write). */
    peakContextTokens: 0,
    llmCalls: 0, toolCalls: 0, toolErrors: 0, fileReads: 0, llmMs: 0, toolMs: 0, cost: 0,
    /** Codemode: scripts run, the tool calls they made, and the text size of what entered the context (script output)
     *  vs. what stayed out of it (nested results). */
    codemode: { scripts: 0, scriptErrors: 0, nestedCalls: 0, outputChars: 0, nestedResultChars: 0 },
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    compactions: [] as Omit<Extract<Event, { type: "compaction" }>, "messages">[],
    projections: 0,
    /** Compaction contracts (remember phase; view projections are counted in `projections` only). */
    contracts: {
      violations: { "no-shrink": 0, thrash: 0 }, viewViolations: { "no-shrink": 0, thrash: 0 },
      boundedFallbacks: 0, boundedExceeded: 0,
      /** Context after each remember compaction (after bounded's fallback, if any), as a fraction of the window. */
      postFractions: [] as number[], meanPostFraction: null as number | null,
    },
  };
  const post = (turn: number, fraction: number, replace: boolean) => {
    const c = s.contracts;
    if (replace && lastPostTurn === turn && c.postFractions.length) c.postFractions[c.postFractions.length - 1] = fraction;
    else c.postFractions.push(fraction);
    lastPostTurn = turn;
    c.meanPostFraction = +(c.postFractions.reduce((a, b) => a + b, 0) / c.postFractions.length).toFixed(4);
  };
  let lastPostTurn = -1;
  function add(e: Event) {
    if (e.type === "llm") {
      const u = e.res.usage;
      s.llmCalls++; s.llmMs += e.res.durationMs ?? 0; s.cost += u.cost.total;
      s.tokens.input += u.input; s.tokens.output += u.output; s.tokens.cacheRead += u.cacheRead; s.tokens.cacheWrite += u.cacheWrite;
      s.tokens.total += u.input + u.output + u.cacheRead + u.cacheWrite;
      s.peakContextTokens = Math.max(s.peakContextTokens, u.input + u.cacheRead + u.cacheWrite);
    } else if (e.type === "tool") {
      s.toolCalls++; s.toolMs += e.res.durationMs ?? 0; if (e.res.isError) s.toolErrors++;
      if (e.parent) { s.codemode.nestedCalls++; s.codemode.nestedResultChars += contentText(e.res.content).length; }
    } else if (e.type === "script") {
      s.codemode.scripts++; if (e.res.isError) s.codemode.scriptErrors++;
      s.codemode.outputChars += contentText(e.res.content).length;
    } else if (e.type === "read") s.fileReads++;
    else if (e.type === "compaction") {
      const { messages: _, ...rest } = e;
      if (e.phase === "view") s.projections++; else s.compactions.push(rest);
      if (e.phase === "remember" && !e.error) post(e.turn, e.after / e.window, false);
    } else if (e.type === "compaction-violation") {
      (e.phase === "view" ? s.contracts.viewViolations : s.contracts.violations)[e.kind]++;
    } else if (e.type === "bounded-fallback") {
      s.contracts.boundedFallbacks++; if (e.exceeded) s.contracts.boundedExceeded++;
      post(e.turn, e.after / e.window, true);
    }
  }
  return { add, stats: s };
}
