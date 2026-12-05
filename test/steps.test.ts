import { describe, expect, test } from "bun:test";
import type { Ctx, Messages, Rewrite } from "../src/core/types";
import { tokens } from "../src/lib/compaction";
import { textOf, user } from "../src/lib/msg";
import { plan } from "../src/steps/init/plan";
import { showPlan } from "../src/steps/view/show-plan";
import { llm } from "../src/steps/think/llm";
import { runTools } from "../src/steps/act/run-tools";
import { noToolCalls } from "../src/steps/stop/no-tool-calls";
import { reflectOnErrors } from "../src/steps/remember/reflect-on-errors";
import { maskObservations } from "../src/steps/compaction/mask-observations";
import { truncate } from "../src/steps/compaction/truncate";
import { piCompact } from "../src/steps/compaction/pi";
import { codexCompact } from "../src/steps/compaction/codex";
import { claudeCodeCompact } from "../src/steps/compaction/claude-code";
import { geminiCompact } from "../src/steps/compaction/gemini";
import { openhandsCompact } from "../src/steps/compaction/openhands";
import { direct } from "../src/steps/tools/direct";
import { assistant, call, fakeIO, history, isSummaryRequest, result, tool, type FakeOptions } from "./fake";

function setup(window = 100_000, o: FakeOptions = {}) {
  const f = fakeIO(o);
  const ctx: Ctx = { io: f.io, system: "sys", tools: direct, window, turn: 1, phase: "remember" };
  return { ...f, ctx };
}

describe("init / view / think / act / stop", () => {
  test("plan hands over a plan, asked with tool calls off", async () => {
    const { ctx, world } = setup();
    let got = "";
    const msgs = [user("t")];
    expect(await plan((p) => (got = p))(msgs, ctx)).toBe(msgs);
    expect(got).toContain("SUMMARY");
    expect(world.requests[0]!.options?.toolChoice).toBe("none");
  });
  test("showPlan pins the plan", async () => {
    const out = await showPlan(() => "1. x")([user("t")], setup().ctx);
    expect(textOf(out[0]!)).toContain("1. x");
  });
  test("llm asks with tools; runTools runs the calls; noToolCalls continues", async () => {
    const { ctx } = setup();
    const reply = await llm([user("t")], ctx);
    const results = await runTools()(reply, { ...ctx, context: [user("t")] });
    expect(results.map((r) => r.role)).toEqual(["toolResult"]);
    expect(noToolCalls({ reply, results, messages: [], turn: 1 })).toBe(false);
    expect(noToolCalls({ reply: assistant([{ type: "text", text: "done" }]), results: [], messages: [], turn: 1 })).toBe(true);
  });
  test("runTools refuses calls from a reply cut off by the output limit", async () => {
    const { ctx, world } = setup();
    const reply = assistant([call("a", "write", { path: "x" })], { stopReason: "length" });
    const [r] = await runTools()(reply, ctx);
    expect(r!.isError).toBe(true);
    expect(textOf(r!)).toContain("output token limit");
    expect(world.toolCalls.length).toBe(0);
  });
  test("runTools runs in parallel unless a tool is sequential", async () => {
    const reply = assistant([call("a", "bash", {}), call("b", "bash", {})]);
    const time = async (tools: FakeOptions["tools"]) => {
      const { ctx } = setup(100_000, { toolDelayMs: 40, tools });
      const t = performance.now();
      expect((await runTools()(reply, ctx)).map((r) => r.toolCallId)).toEqual(["a", "b"]);
      return performance.now() - t;
    };
    expect(await time([tool("bash")])).toBeLessThan(75);
    expect(await time([tool("bash", { executionMode: "sequential" })])).toBeGreaterThanOrEqual(75);
  });
});

describe("remember", () => {
  test("reflectOnErrors nudges after k errors in a row, then counts again from the nudge", async () => {
    const msgs: Messages = [user("t")];
    const errs = (n: number) => { for (let i = 0; i < n; i++) { const c = call(`e${msgs.length}`, "bash", {}); msgs.push(assistant([c]), result(c, "boom", true)); } };
    const step = reflectOnErrors(3);
    errs(2);
    expect(await step(msgs, setup().ctx)).toBe(msgs);
    errs(1);
    const nudged = await step(msgs, setup().ctx);
    expect(textOf(nudged.at(-1)!)).toContain("3 tool errors in a row");
    msgs.splice(0, msgs.length, ...nudged);
    errs(1);
    expect(await step(msgs, setup().ctx)).toBe(msgs);
  });
});

describe("compaction", () => {
  test("maskObservations keeps the first keepFirst and last keepLast outputs", async () => {
    const msgs = await history(8);
    const out = await maskObservations({ keepFirst: 1, keepLast: 3 })(msgs, setup().ctx);
    const obs = out.filter((m) => m.role === "toolResult").map(textOf);
    expect(obs.filter((t) => t.startsWith("Old environment output")).length).toBe(4);
    expect(obs[0]).not.toStartWith("Old");
    expect(obs.slice(-3).every((t) => !t.startsWith("Old"))).toBe(true);
    expect(msgs.filter((m) => m.role === "toolResult").every((m) => !textOf(m).startsWith("Old"))).toBe(true);
  });

  const compactors: Record<string, () => Rewrite> = {
    pi: () => piCompact(), codex: () => codexCompact(), "claude-code": () => claudeCodeCompact(),
    gemini: () => geminiCompact(), openhands: () => openhandsCompact(), truncate: () => truncate(),
  };
  for (const [name, make] of Object.entries(compactors)) {
    test(`${name}: fires over its threshold, shrinks, never starts with a tool result, asks with tools off`, async () => {
      const { ctx, world, compactions } = setup(16_000);
      const msgs = await history(10);
      const out = await make()(msgs, ctx);
      expect(compactions().length).toBe(1);
      expect(tokens(out)).toBeLessThan(tokens(msgs));
      expect(out[0]!.role).not.toBe("toolResult");
      expect(world.requests.every(isSummaryRequest)).toBe(true);
      expect(world.toolCalls.length).toBe(0);
    });
    test(`${name}: does nothing under its threshold`, async () => {
      const { ctx, world } = setup(1_000_000);
      const msgs = await history(10);
      expect(await make()(msgs, ctx)).toBe(msgs);
      expect(world.requests.length).toBe(0);
    });
  }

  test("pi keeps a compactionSummary plus the recent tail, and updates it next time", async () => {
    const { ctx, world } = setup(16_000);
    const first = await piCompact()(await history(10), ctx);
    expect(first[0]!.role).toBe("compactionSummary");
    expect(first.at(-1)!.role).toBe("toolResult");
    const more = [...first, ...(await history(6)).slice(1)];
    const second = await piCompact()(more, ctx);
    expect(second.filter((m) => m.role === "compactionSummary").length).toBe(1);
    expect(textOf(world.requests.at(-1)!.messages[0]!)).toContain("<previous-summary>");
  });

  test("truncate keeps one note and does not grow when applied again", async () => {
    const { ctx } = setup(16_000);
    let msgs = await truncate()(await history(10), ctx);
    msgs = await truncate()([...msgs, ...(await history(10)).slice(1)], ctx);
    expect(msgs.filter((m) => m.role === "custom").length).toBe(1);
    expect(textOf(msgs[0]!)).toBe("fix the bug");
    expect(tokens(msgs)).toBeLessThan(0.6 * 16_000);
  });

  test("claude-code attaches recently touched files through readFile, not tool calls", async () => {
    const { ctx, events, world } = setup(16_000);
    const out = await claudeCodeCompact()(await history(10), ctx);
    expect(out.filter((m) => textOf(m).startsWith("Note: f")).length).toBe(5);
    expect(events.filter((e) => e.type === "read").length).toBe(5);
    expect(world.toolCalls.length).toBe(0);
  });

  test("a failed compaction is logged and leaves the messages alone", async () => {
    const { ctx, compactions } = setup(16_000);
    const failing = { ...ctx, io: { ...ctx.io, llm: async () => assistant([], { stopReason: "error", errorMessage: "nope" }) } };
    const msgs = await history(10);
    expect(await codexCompact()(msgs, failing)).toBe(msgs);
    expect(compactions()[0]).toMatchObject({ name: "codex", error: "summary failed: nope" });
  });
});
