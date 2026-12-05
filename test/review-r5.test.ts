/** Regression tests for the round-5 review. */
import { describe, expect, test } from "bun:test";
import { $ } from "bun";
import { agent } from "../src/agent";
import { tally, type IOLog } from "../src/core/run";
import type { Ctx, Event, Messages, Rewrite } from "../src/core/types";
import { defineCompaction, messageTokens, overWindow, tokens } from "../src/lib/compaction";
import { handoffMessage, textOf, user } from "../src/lib/msg";
import { bounded } from "../src/steps/compaction/bounded";
import { piCompact } from "../src/steps/compaction/pi";
import { reflectOnErrors } from "../src/steps/remember/reflect-on-errors";
import { codemode } from "../src/steps/tools/codemode";
import { direct } from "../src/steps/tools/direct";
import pi from "../src/styles/pi";
import { assistant, call, fakeIO, fakeWorld, history, plain, result, run } from "./fake";

const stats = (ev: Event[]) => { const t = tally(); ev.forEach(t.add); return t.stats; };
const only = agent({ tools: codemode({ mode: "only" }) });

describe("SF1: replay never serves an unfinished entry", () => {
  test("a log cut off by a failing model call: replay goes live there and completes", async () => {
    const record: IOLog = [];
    let n = 0;
    const broken = { ...fakeWorld({ turns: 4 }), llm: async () => { throw new Error("connection reset"); } };
    const healthy = fakeWorld({ turns: 4 });
    const flaky = { ...healthy, llm: (req: never) => (++n === 3 ? broken.llm() : healthy.llm(req)) };
    await expect(run(pi, "task", fakeIO({ world: flaky as never, record }).io)).rejects.toThrow("connection reset");
    expect(record.at(-1)).toMatchObject({ kind: "llm", done: false });
    const resumed = fakeIO({ world: fakeWorld({ turns: 4 }), replay: JSON.parse(JSON.stringify(record)) });
    const r = await run(pi, "task", resumed.io);
    expect(r.reason).toBe("completed");
    expect(() => stats(resumed.events)).not.toThrow();
    expect(resumed.events.some((e) => e.type === "llm" && !e.replayed)).toBe(true);
  });

  test("an unfinished script entry (pre-`done` log without res) runs live instead of crashing", async () => {
    const record: IOLog = [];
    await run(only, "task", fakeIO({ turns: 2, record }).io);
    const log: IOLog = JSON.parse(JSON.stringify(record));
    const s = log.find((e) => e.kind === "script")!;
    delete (s as { res?: unknown }).res; delete s.done;
    const replay = fakeIO({ turns: 2, replay: log });
    expect((await run(only, "task", replay.io)).reason).toBe("completed");
    expect(replay.events.some((e) => e.type === "script" && !e.replayed)).toBe(true);
  });

  test("out of fuel in a nested call: the script's nested count matches the tool entries recorded", async () => {
    const record: IOLog = [];
    const many = () => `for (let i = 0; i < 20; i++) await tools.bash({ command: "x" + i });`;
    await expect(run(only, "task", fakeIO({ turns: 1, script: many, fuel: 6, record }).io)).rejects.toThrow("fuel");
    const i = record.findIndex((e) => e.kind === "script");
    expect(record[i]!.nested).toBe(record.slice(i + 1).filter((e) => e.kind === "tool").length);
  });
});

describe("SF2: bounded fires on compactions only, and falls back from r's input", () => {
  const setup = (window: number) => {
    const f = fakeIO();
    const ctx: Ctx = { io: f.io, system: "sys", tools: direct, window, turn: 1, phase: "remember" };
    return { ...f, ctx };
  };

  test("a summary-only rewrite (codex/claude-code shape) over the limit: the newest real turns are kept", async () => {
    const { ctx } = setup(16_000);
    const msgs = await history(4);
    const summaryOnly = defineCompaction({ name: "summary-only", when: () => true, rewrite: async (m) => [handoffMessage("s", "s".repeat(60_000), m)] });
    const out = await bounded(summaryOnly, { limit: 0.5 })(msgs, ctx);
    expect(tokens(out)).toBeLessThanOrEqual(8_000);
    expect(out.slice(-2)).toEqual(msgs.slice(-2));
  });

  test("a nudge from reflectOnErrors chained after a compaction that did not fire is not a compaction", async () => {
    const { ctx, events } = setup(16_000);
    const errors = [user("t")];
    for (let k = 0; k < 3; k++) {
      const a = assistant([call(`e${k}`, "bash", { command: "x" })]);
      errors.push(a, result(a.content[0] as never, "fail ".repeat(1500), true));
    }
    const chain: Rewrite = async (m, c) => reflectOnErrors(3)(await piCompact()(m, c), c);
    const out = await bounded(chain, { limit: 0.1 })(errors, ctx);
    expect(out.length).toBe(errors.length + 1); // the nudge, nothing dropped
    expect(events.some((e) => e.type === "bounded-fallback")).toBe(false);
  });
});

describe("SF3: overflow recovery measures messages on both sides", () => {
  test("a rewrite that drops history without restamping (usage anchor kept) still counts as shrinking", async () => {
    let n = 0;
    const OVERFLOW = () => assistant([], { stopReason: "error", errorMessage: "prompt is too long: 300000 tokens > 200000 maximum" });
    const f = fakeIO({ turns: 8, usage: true, respond: (r) => (r.tools?.length && ++n === 6 ? OVERFLOW() : undefined) });
    const dropOld: Rewrite = async (m, c) => (c.overflow ? [m[0]!, ...m.slice(-2)] : m);
    const r = await run(agent({ remember: dropOld }), "task", f.io);
    expect(r.reason).toBe("completed");
  });
});

describe("SF4: analysis columns", () => {
  test("contract totals are NaN when no trial reports them; codemode columns come from summary.json", async () => {
    const py = `import json,sys; sys.path.insert(0, "analysis"); import summarize as s
print(json.dumps([s.total([float("nan")]), s.total([1, float("nan"), 2]), s.fmt_n(float("nan")),
  s.codemode_cols({"toolCalls": 9, "codemode": {"scripts": 3, "nestedCalls": 7, "outputToNestedRatio": 0.5}})]).replace("NaN", "null"))`;
    const [none, some, shown, cols] = JSON.parse(await $`python3 -c ${py}`.text());
    expect(none).toBeNull();
    expect(some).toBe(3);
    expect(shown).toBe("–");
    expect(cols).toEqual({ tool_calls: 9, scripts: 3, nested_calls: 7, output_to_nested_ratio: 0.5 });
  });
});
