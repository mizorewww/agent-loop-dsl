/** Regression tests for the round-4 review (bounded holes, codemode lifecycle and replay, contracts, analysis). */
import { describe, expect, test } from "bun:test";
import { $ } from "bun";
import { agent } from "../src/agent";
import { OutOfFuel, tally, type IOLog } from "../src/core/run";
import type { Ctx, Event, Messages, Rewrite } from "../src/core/types";
import { defineCompaction, messageTokens, overWindow, summaryOptions, tokens } from "../src/lib/compaction";
import { fileOps, handoffMessage, textOf, user } from "../src/lib/msg";
import { bounded } from "../src/steps/compaction/bounded";
import { geminiCompact } from "../src/steps/compaction/gemini";
import { truncate } from "../src/steps/compaction/truncate";
import { codemode } from "../src/steps/tools/codemode";
import { direct } from "../src/steps/tools/direct";
import { assistant, call, fakeIO, history, plain, result, run, type FakeOptions } from "./fake";

const setup = (window: number, o: FakeOptions = {}) => {
  const f = fakeIO(o);
  const ctx: Ctx = { io: f.io, system: "sys", tools: direct, window, turn: 1, phase: "remember" };
  return { ...f, ctx };
};
const big = (lines: number) => Array.from({ length: lines }, (_, i) => `line ${i} ${"x".repeat(40)}`).join("\n");
const oneHugeTurn = (): Messages => {
  const a = assistant([call("c1", "read", { path: "big.py" })]);
  return [user("fix the bug"), a, result(a.content[0] as never, big(2000))];
};
const only = agent({ tools: codemode({ mode: "only" }) });

describe("B1: bounded holds when r fires but fails, throws, or finds no cut", () => {
  test("a defineCompaction that throws: fallback applies", async () => {
    const failing = defineCompaction({ name: "fail", when: () => true, rewrite: () => { throw new Error("model down"); } });
    const { ctx, events } = setup(16_000);
    const out = await bounded(failing, { limit: 0.5 })(oneHugeTurn(), ctx);
    expect(tokens(out)).toBeLessThanOrEqual(8_000);
    expect(events.some((e) => e.type === "bounded-fallback")).toBe(true);
  });

  test("a raw rewrite that throws: fallback applies, the run does not crash", async () => {
    const raw: Rewrite = async () => { throw new Error("agent-written bug"); };
    const { ctx } = setup(16_000);
    expect(tokens(await bounded(raw, { limit: 0.5 })(oneHugeTurn(), ctx))).toBeLessThanOrEqual(8_000);
  });

  test("a compaction with no cut point (truncate on one huge turn): fallback cuts the turn; no-shrink reported", async () => {
    const { ctx, events } = setup(16_000);
    const msgs = oneHugeTurn();
    expect(await truncate()(msgs, ctx)).toBe(msgs); // faithful: unchanged, but reported
    expect(events.filter((e) => e.type === "compaction-violation").map((e) => e.type === "compaction-violation" && e.kind))
      .toEqual(["no-shrink", "thrash"]);
    const out = await bounded(truncate(), { limit: 0.5 })(msgs, ctx);
    expect(tokens(out)).toBeLessThanOrEqual(8_000);
    expect(textOf(out.at(-1)!)).toEndWith("within its bound]");
  });

  test("a rewrite that did not fire is left alone, even over the limit", async () => {
    const { ctx } = setup(16_000);
    const msgs = oneHugeTurn();
    const idle = defineCompaction({ name: "idle", when: () => false, rewrite: async () => [] });
    expect(await bounded(idle, { limit: 0.5 })(msgs, ctx)).toBe(msgs);
  });
});

describe("B2: codemode lifecycle", () => {
  test("out of fuel stops a script that catches errors in a loop, at once", async () => {
    const spin = () => `while (true) { try { await tools.bash({ command: "x" }); } catch (e) {} }`;
    const f = fakeIO({ turns: 5, script: spin, fuel: 10 });
    const t0 = Date.now();
    await expect(run(only, "task", f.io)).rejects.toBeInstanceOf(OutOfFuel);
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(f.world.toolCalls.length).toBeLessThanOrEqual(10);
  });

  test("a call the script did not await settles before the script's result", async () => {
    const fireAndForget = () => `tools.bash({ command: "slow" });\nreturn "done";`;
    const record: IOLog = [];
    const f = fakeIO({ turns: 1, script: fireAndForget, toolDelayMs: 150, record });
    await run(only, "task", f.io);
    const kinds = f.events.filter((e) => e.type === "tool" || e.type === "script").map((e) => e.type);
    expect(kinds).toEqual(["tool", "script"]);
    expect(record.every((e) => e.res !== undefined)).toBe(true);
  });
});

describe("B3: replay serves a script from the log without running it", () => {
  test("a script with Date.now()/Math.random() in its arguments replays without touching the world", async () => {
    const random = () => `const a = await tools.bash({ command: "echo " + Date.now() + Math.random() });\nreturn a.output.length;`;
    const record: IOLog = [];
    const live = fakeIO({ record, turns: 3, script: random });
    const a = await run(only, "task", live.io);
    expect(record.find((e) => e.kind === "script")!.nested).toBe(1);
    const dead = { ...live.world, llm: () => { throw new Error("live llm"); }, tool: () => { throw new Error("live tool"); } };
    const replay = fakeIO({ world: dead as never, replay: record, script: random });
    const b = await run(only, "task", replay.io);
    expect(plain(b.messages)).toEqual(plain(a.messages));
    const stats = (ev: Event[]) => { const t = tally(); ev.forEach(t.add); return t.stats; };
    expect(plain(stats(replay.events))).toEqual(plain(stats(live.events)));
    expect(replay.io.fuelLeft()).toBe(live.io.fuelLeft());
  });
});

describe("B4: analysis attributes compaction LLM calls", () => {
  test("claude-code re-reads between summary and compaction; view projections and overflows take no cost", async () => {
    const ev = [
      { event: "llm", in: 100, out: 10, calls: 1, stop: "toolUse" }, { event: "tool" },
      { event: "llm", in: 1000, out: 200, calls: 0, stop: "stop" }, // the summary
      { event: "read" }, { event: "read" },
      { event: "compaction", phase: "remember" },
      { event: "llm", in: 100, out: 10, calls: 1, stop: "toolUse" },
      { event: "compaction", phase: "view" },
      { event: "llm", in: 100, out: 0, calls: 0, stop: "error" }, // overflowed agent call
      { event: "compaction", phase: "remember" },
    ];
    const py = `import json,sys; sys.path.insert(0, "analysis"); import summarize as s; print(json.dumps(s.event_stats(json.loads(sys.stdin.read()))))`;
    const out = JSON.parse(await $`python3 -c ${py} < ${new Response(JSON.stringify(ev))}`.text());
    expect(out.comp_llm).toBe(1);
    expect(out.main_llm).toBe(3);
    expect(out.projections).toBe(1);
  });
});

describe("should-fix", () => {
  test("S1: bash with a non-zero exit resolves to its object (as the description says); max_output_tokens 0 cuts", async () => {
    const check = () => `const r = await tools.bash({ command: "false" });\nreturn "exit " + r.exit_code;`;
    const f = fakeIO({ turns: 1, script: check, toolError: true });
    const r = await run(only, "task", f.io);
    expect(textOf(r.messages.find((m) => m.role === "toolResult")!)).toContain("exit 1");
    expect(f.world.requests[0]!.tools![0]!.description).toContain("resolves on failure too");
    const zero = () => `// @options: {"max_output_tokens": 0}\nreturn "y".repeat(5000);`;
    const g = fakeIO({ turns: 1, script: zero });
    const r2 = await run(only, "task", g.io);
    expect(textOf(r2.messages.find((m) => m.role === "toolResult")!).length).toBeLessThan(500);
  });

  test("S2: bounded pins the run's task on a second compaction, after the first replaced it", async () => {
    const summarizeAll: Rewrite = async (m) => [handoffMessage("summary", "s".repeat(80_000), m), ...m.slice(-2)];
    const f = fakeIO({ turns: 10 });
    let task: unknown;
    const r = await agent({ remember: defineCompaction({ name: "big", ...{ when: overWindow(0.3) }, rewrite: summarizeAll }) })(
      "THE TASK", { io: f.io, window: 16_000, remember: (rw) => async (m, c) => { task = c.task; return bounded(rw, { limit: 0.5 })(m, c); } });
    expect(r.reason).toBe("completed");
    const fallbacks = f.events.filter((e) => e.type === "bounded-fallback");
    expect(fallbacks.length).toBeGreaterThan(1);
    for (const e of fallbacks) expect(e.type === "bounded-fallback" && e.messages[0]).toBe(task as never);
  });

  test("S3: summary headroom only when the world reasons, clamped to the model's output limit", () => {
    const { ctx } = setup(16_000);
    const withModel = (reasoning: boolean, thinking: string | undefined, maxTokens: number) =>
      ({ ...ctx, io: { ...ctx.io, model: { ...ctx.io.model, reasoning, maxTokens }, thinking } }) as Ctx;
    expect(summaryOptions(withModel(true, "max", 131_072), { maxTokens: 1000 })).toEqual({ maxTokens: 33_768 });
    expect(summaryOptions(withModel(true, "off", 131_072), { maxTokens: 1000 })).toEqual({ maxTokens: 1000 });
    expect(summaryOptions(withModel(true, "max", 8_192), { maxTokens: 1000 })).toEqual({ maxTokens: 8_192 });
    expect(summaryOptions(withModel(false, "max", 131_072), { maxTokens: 1000 })).toEqual({ maxTokens: 1000 });
  });

  test("S4: contracts compare like with like: usage overhead counts toward thrash", async () => {
    const msgs = await history(3);
    const last = msgs.findLast((m) => m.role === "assistant")!;
    if (last.role === "assistant") last.usage = { ...last.usage, totalTokens: messageTokens(msgs.slice(0, msgs.indexOf(last) + 1)) + 3_000 };
    const dropFirstTurn = defineCompaction({
      name: "drop", when: () => true, trigger: (ctx) => 0.5 * ctx.window, rewrite: async (m) => [m[0]!, handoffMessage("n", "x", m), ...m.slice(3)],
    });
    const { ctx, events } = setup(16_000);
    await dropFirstTurn(msgs, ctx);
    const v = events.flatMap((e) => (e.type === "compaction-violation" ? [e] : []));
    expect(v.map((e) => e.kind)).toEqual(["thrash"]); // messages alone (~6.3k) are under 8k − 800; with +3k overhead not
    expect(v[0]!.overhead).toBeGreaterThan(2_900);
    expect(v[0]!.after).toBeLessThan(8_000 - 800);
  });

  test("S5: a bounded fallback in view is not counted as a remember compaction", () => {
    const t = tally();
    t.add({ type: "bounded-fallback", name: "b", phase: "view", turn: 1, before: 10, after: 5, overhead: 0, limit: 6, window: 10, exceeded: false, messages: [] });
    expect(t.stats.contracts.boundedFallbacks).toBe(0);
    expect(t.stats.contracts.viewBoundedFallbacks).toBe(1);
    expect(t.stats.contracts.postFractions).toEqual([]);
  });
});

describe("nits", () => {
  test("script paths are found anywhere in a call's arguments", () => {
    const code = `await tools.edit({ edits: [{ oldText: "a", newText: "b" }], path: "x.py" });\nawait tools.read({ path: 'y.py' });`;
    expect(fileOps(call("c", "codemode", { code }))).toEqual([{ tool: "edit", path: "x.py" }, { tool: "read", path: "y.py" }]);
  });

  test("gemini never double-wraps a snapshot cut before its closing tag", async () => {
    const cut = assistant([{ type: "text", text: "<state_snapshot>\n<overall_goal>fix</overall_goal>" }]);
    const { ctx } = setup(16_000, { respond: () => cut });
    const out = await geminiCompact()(await history(6), ctx);
    expect(textOf(out[0]!).match(/<state_snapshot>/g)!.length).toBe(1);
  });
});
