import type { IO, State, Step } from "./types";

export class OutOfFuel extends Error {}

export type IOLog = { kind: "llm" | "tool"; req: unknown; res: unknown }[];

/** Requests are compared without timestamps, so a replay matches a run made at another time. */
const key = (x: unknown) => JSON.stringify(x, (k, v) => (k === "timestamp" ? undefined : v));

/** Wrap a base IO with fuel, recording and replay. Replay serves recorded results until the program diverges. */
export function guard(base: IO, opts: { fuel: number; record?: IOLog; replay?: IOLog }): IO & { fuelLeft(): number } {
  let fuel = opts.fuel, cursor = 0, replaying = !!opts.replay;
  const wrap = <K extends "llm" | "tool">(kind: K): IO[K] => (async (req: unknown) => {
    if (--fuel < 0) throw new OutOfFuel(`fuel exhausted (${opts.fuel})`);
    const r = replaying ? opts.replay![cursor] : undefined;
    if (r && r.kind === kind && key(r.req) === key(req)) { cursor++; opts.record?.push(r); return r.res; }
    replaying = false;
    const res = await (base[kind] as (q: unknown) => Promise<unknown>)(req);
    opts.record?.push({ kind, req, res });
    return res;
  }) as IO[K];
  return { ...base, llm: wrap("llm"), tool: wrap("tool"), fuelLeft: () => Math.max(fuel, 0) };
}

export const initState = (task: string, extra: Partial<State> = {}): State => ({
  system: "", context: [], fresh: [], mem: {}, turn: 0, done: false,
  messages: [{ role: "user", content: task, timestamp: Date.now() }], ...extra,
});

export async function run(main: Step, task: string, io: IO): Promise<State> {
  return main(initState(task), io);
}
