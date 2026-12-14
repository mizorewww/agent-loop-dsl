/** Compaction contracts (reported, never enforced) and the `bounded` combinator. */
import { describe, expect, test } from "bun:test";
import { agent } from "../src/agent";
import { tally, type IOLog } from "../src/core/run";
import type { Ctx, Event, Messages, Rewrite } from "../src/core/types";
import {
  capText, defineCompaction, overWindow, pastWindow, remainingTokensBelow, summarize, tokens, windowUsed,
} from "../src/lib/compaction";
import { handoffMessage, textOf, user } from "../src/lib/msg";
import { bounded } from "../src/steps/compaction/bounded";
import { claudeCodeCompact } from "../src/steps/compaction/claude-code";
import { piCompact } from "../src/steps/compaction/pi";
import { direct } from "../src/steps/tools/direct";
import { styles } from "../src/styles";
import { estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { assistant, call, fakeIO, fakeWorld, history, plain, result, run, type FakeOptions } from "./fake";

const setup = (window: number, o: FakeOptions & { world?: ReturnType<typeof fakeWorld> } = {}) => {
  const f = fakeIO(o);
  const ctx: Ctx = { io: f.io, system: "sys", tools: direct, window, turn: 1, phase: "remember" };
  return { ...f, ctx };
};
const violations = (events: Event[]) => events.flatMap((e) => (e.type === "compaction-violation" ? [e] : []));
const longSummary = (tokens: number) => assistant([{ type: "text", text: `<summary>${"s".repeat(tokens * 4)}</summary>` }]);
const big = (lines: number) => Array.from({ length: lines }, (_, i) => `line ${i} ${"x".repeat(40)}`).join("\n");

describe("compaction conditions", () => {
  test("a fraction and a token reserve both exclude the exact boundary", () => {
    const msgs = [user("a fixed amount of text")];
    const used = tokens(msgs);
    const { ctx } = setup(used * 2);
    const conditions = [
      windowUsed(0.5),
      remainingTokensBelow(used),
      remainingTokensBelow((window) => window / 2),
    ];
    for (const when of conditions) {
      expect(when(msgs, ctx)).toBe(false);
      expect(when(msgs, { ...ctx, window: ctx.window - 1 })).toBe(true);
      expect(when(msgs, { ...ctx, window: ctx.window + 1 })).toBe(false);
    }
  });

  test("fraction, reserve and legacy spread report the same thrash threshold", async () => {
    const msgs = await history(3);
    for (const condition of [{ when: windowUsed(0.5) }, { when: remainingTokensBelow(8_000) }, pastWindow(0.5)]) {
      const { ctx, events } = setup(16_000);
      const compact = defineCompaction({ name: "same", ...condition, rewrite: (m) => m });
      await compact(msgs, ctx);
      expect(violations(events).map((e) => [e.kind, e.trigger])).toEqual([
        ["no-shrink", 8_000], ["thrash", 8_000],
      ]);
    }
  });

  test("an explicit diagnostic threshold overrides the default without changing when", async () => {
    const { ctx, events } = setup(16_000);
    const compact = defineCompaction({
      name: "custom", when: windowUsed(0.5), trigger: () => 15_000, rewrite: (m) => m,
    });
    await compact(await history(3), ctx);
    expect(violations(events).map((e) => [e.kind, e.trigger])).toEqual([["no-shrink", 15_000]]);
  });

  test("only overflow recovery in remember bypasses the condition", async () => {
    const { ctx, events } = setup(262_144);
    const msgs = [user("small")];
    const compact = defineCompaction({
      name: "forced", when: remainingTokensBelow((window) => Math.min(16_384, window / 4)),
      rewrite: (m) => m,
    });
    await compact(msgs, ctx);
    await compact(msgs, { ...ctx, phase: "view", overflow: true });
    expect(events).toHaveLength(0);
    await compact(msgs, { ...ctx, overflow: true });
    expect(violations(events).map((e) => [e.kind, e.trigger])).toEqual([["no-shrink", 245_760]]);
  });

  test("the original overWindow predicate alone still checks only for shrinkage", async () => {
    const { ctx, events } = setup(16_000);
    const compact = defineCompaction({ name: "old", when: overWindow(0.5), rewrite: (m) => m });
    await compact(await history(3), ctx);
    expect(violations(events).map((e) => [e.kind, e.trigger])).toEqual([["no-shrink", null]]);
  });
});

describe("contracts: known counterexamples show up as violations", () => {
  test("pi: the newest turn alone is larger than keepRecent, so the compaction cannot shrink", async () => {
    // one small old turn, then a turn whose output exceeds keepRecent: pi keeps that whole turn and adds its summary
    const msgs: Messages = [user("fix the bug")];
    const a0 = assistant([call("c0", "bash", { command: "ls" })]);
    msgs.push(a0, result(a0.content[0] as never, "a.py b.py"));
    const a1 = assistant([call("c1", "read", { path: "big.py" })]);
    msgs.push(a1, result(a1.content[0] as never, big(1000)));
    const { ctx, events } = setup(16_000, { respond: () => longSummary(1500) });
    const out = await piCompact({ reserve: 4_000, keepRecent: 2_000 })(msgs, ctx);
    const v = violations(events);
    expect(tokens(out)).toBeGreaterThanOrEqual(tokens(msgs));
    expect(v.map((e) => e.kind)).toEqual(["no-shrink", "thrash"]);
    expect(v[0]).toMatchObject({ name: "pi", trigger: 12_000, margin: 800 });
  });

  test("claude-code: re-reading 5 files at a small window grows the context", async () => {
    const world = { ...fakeWorld(), readFile: async () => "y".repeat(20_000) };
    const { ctx, events } = setup(12_000, { world } as never);
    const msgs = await history(4);
    const out = await claudeCodeCompact()(msgs, ctx);
    expect(out.filter((m) => m.role === "custom" && m.customType === "claude-code-file").length).toBe(4);
    expect(violations(events).map((e) => e.kind)).toEqual(["no-shrink", "thrash"]);
  });

  test("thrash: a compaction that shrinks only a little stays above trigger − δ", async () => {
    // shortens the newest message by 200 characters (~57 tokens)
    const dropOne = defineCompaction({
      name: "trim-newest", when: overWindow(0.5), trigger: (ctx) => 0.5 * ctx.window,
      rewrite: (msgs) => [...msgs.slice(0, -1), { ...msgs.at(-1)!, content: [{ type: "text", text: textOf(msgs.at(-1)!).slice(200) }] } as never],
    });
    const { ctx, events } = setup(16_000);
    const msgs = await history(3); // ~9.4k tokens, trigger 8k, δ 800
    const out = await dropOne(msgs, ctx);
    expect(tokens(out)).toBeLessThan(tokens(msgs));
    expect(violations(events).map((e) => e.kind)).toEqual(["thrash"]);
    // a whole run: it fires every turn past the trigger, every time a thrash
    const f = fakeIO({ turns: 8 });
    await run(agent({ remember: dropOne }), "task", f.io, 16_000);
    const t = tally(); f.events.forEach(t.add);
    expect(t.stats.contracts.violations.thrash).toBe(t.stats.compactions.length);
    expect(t.stats.contracts.violations.thrash).toBeGreaterThan(1);
  });

  test("violations never alter the result: the rewrite's own output is returned", async () => {
    let produced: Messages | undefined;
    const grow = defineCompaction({ name: "grow", when: () => true, rewrite: (msgs) => (produced = [...msgs, ...msgs]) });
    const { ctx, events } = setup(16_000);
    const msgs = await history(2);
    expect(await grow(msgs, ctx)).toBe(produced!);
    expect(violations(events).map((e) => e.kind)).toEqual(["no-shrink"]); // no trigger: shrink check only
  });

  test("replay reproduces violations and contract stats", async () => {
    const record: IOLog = [];
    const world = { ...fakeWorld({ turns: 10, usage: true }), readFile: async () => "y".repeat(20_000) };
    const live = fakeIO({ record, world } as never);
    await run(styles["claude-code"]!, "task", live.io, 8_000);
    const dead = { ...live.world, llm: () => { throw new Error("live"); }, tool: () => { throw new Error("live"); } };
    const replay = fakeIO({ world: dead as never, replay: record });
    await run(styles["claude-code"]!, "task", replay.io, 8_000);
    const stats = (ev: Event[]) => { const t = tally(); ev.forEach(t.add); return t.stats.contracts; };
    expect(plain(violations(replay.events))).toEqual(plain(violations(live.events)));
    expect(plain(stats(replay.events))).toEqual(plain(stats(live.events)));
    expect(stats(live.events).postFractions.length).toBeGreaterThan(0);
    expect(violations(live.events).length).toBeGreaterThan(0);
  });
});

describe("bounded", () => {
  /** An adversarial "compaction" that doubles the history and adds junk. */
  const grow: Rewrite = async (msgs) => [...msgs, ...msgs, handoffMessage("junk", "z".repeat(40_000), msgs)];

  test("enforces |out| ≤ limit for a rewrite that grows the history, and keeps the task", async () => {
    for (const n of [1, 3, 8]) {
      const { ctx, events } = setup(16_000);
      const msgs = await history(n);
      const out = await bounded(grow, { limit: 0.5 })(msgs, ctx);
      expect(tokens(out)).toBeLessThanOrEqual(8_000);
      expect(out[0]).toBe(msgs[0]!);
      expect(out.slice(1).every((m, i) => i > 0 || m.role !== "toolResult")).toBe(true);
      const ids = new Set(out.flatMap((m) => (m.role === "assistant" ? m.content.filter((c) => c.type === "toolCall").map((c) => c.id) : [])));
      expect(out.every((m) => m.role !== "toolResult" || ids.has(m.toolCallId))).toBe(true);
      const e = events.find((x) => x.type === "bounded-fallback");
      expect(e).toMatchObject({ limit: 8_000, exceeded: false });
    }
  });

  test("limit in tokens; a result already within the limit is untouched; no fallback when r does not fire", async () => {
    const { ctx, events } = setup(16_000);
    const msgs = await history(3);
    const shrink: Rewrite = async (m) => [m[0]!];
    expect(await bounded(shrink, { limit: 5_000 })(msgs, ctx)).toEqual([msgs[0]!]);
    expect(await bounded(async (m) => m, { limit: 10 })(msgs, ctx)).toBe(msgs);
    expect(events.some((e) => e.type === "bounded-fallback")).toBe(false);
  });

  test("a newest turn larger than the limit is kept with its output cut, not dropped", async () => {
    const { ctx } = setup(16_000);
    const msgs: Messages = [user("fix the bug")];
    const a1 = assistant([call("c1", "read", { path: "big.py" })]);
    msgs.push(a1, result(a1.content[0] as never, big(2000)));
    const summarizeFront: Rewrite = async (m) => [handoffMessage("summary", "earlier work", m), ...m];
    const out = await bounded(summarizeFront, { limit: 0.5 })(msgs, ctx);
    expect(tokens(out)).toBeLessThanOrEqual(8_000);
    expect(tokens(out)).toBeGreaterThan(7_000);
    expect(textOf(out.at(-1)!)).toEndWith("within its bound]");
    expect(out.at(-2)).toBe(a1);
  });

  test("pinned content over the limit: returned honestly with exceeded: true", async () => {
    const { ctx, events } = setup(16_000);
    const msgs = [user("t".repeat(40_000)), ...(await history(2)).slice(1)];
    const out = await bounded(grow, { limit: 0.5 })(msgs, ctx);
    expect(out.length).toBe(2); // task + note
    expect(events.find((e) => e.type === "bounded-fallback")).toMatchObject({ exceeded: true });
  });

  test("composes with every style's remember (via Run.remember, like --bounded)", async () => {
    for (const [name, main] of Object.entries(styles)) {
      const f = fakeIO({ turns: 12, usage: true, respond: (r) => (r.options?.toolChoice === "none" || !r.tools?.length ? longSummary(5_000) : undefined) });
      const sizes: number[] = [];
      const wrap = (r: Rewrite): Rewrite => async (m, c) => {
        const out = await bounded(r, { limit: 0.6 })(m, c);
        if (out !== m) sizes.push(tokens(out));
        return out;
      };
      const r = await main("fix the bug", { io: f.io, window: 12_000, remember: wrap });
      expect(r.reason, name).toBe("completed");
      expect(sizes.every((s) => s <= 0.6 * 12_000), name).toBe(true);
    }
  });
});

describe("summary maxTokens", () => {
  test("caps the visible summary and leaves reasoning headroom on the request", async () => {
    const { ctx, world } = setup(16_000, { respond: () => longSummary(5_000) });
    const text = await summarize(await history(2), "summarize", ctx, { maxTokens: 300 });
    expect(estimateTextTokens(text)).toBeLessThanOrEqual(300);
    expect(text).toEndWith("[summary truncated]");
    expect(world.requests.at(-1)!.options?.maxTokens).toBe(300); // fake model has no reasoning: no headroom
    const reasoning = setup(16_000, { respond: () => longSummary(10) });
    Object.assign(reasoning.ctx.io, { model: { ...reasoning.ctx.io.model, reasoning: true, maxTokens: 131_072 }, thinking: "max" });
    await summarize(await history(1), "summarize", reasoning.ctx, { maxTokens: 300 });
    expect(reasoning.world.requests.at(-1)!.options?.maxTokens).toBe(300 + 32_768); // thinking on: reasoning headroom
  });

  test("a reply cut off by the limit is kept if it has text; default unchanged", async () => {
    const cut = assistant([{ type: "text", text: "partial summary" }], { stopReason: "length" });
    const { ctx } = setup(16_000, { respond: () => cut });
    expect(await summarize(await history(1), "s", ctx, { maxTokens: 100 })).toBe("partial summary");
    await expect(summarize(await history(1), "s", ctx)).rejects.toThrow("output token limit");
    expect(capText("abc", 10)).toBe("abc");
  });
});
