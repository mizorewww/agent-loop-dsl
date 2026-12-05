/** Regression tests for the round-2 review. */
import { describe, expect, test } from "bun:test";
import { agent } from "../src/agent";
import { OutOfFuel } from "../src/core/run";
import type { Ctx, LLMRequest, Messages } from "../src/core/types";
import { direct } from "../src/steps/tools/direct";
import { askInContext, defineCompaction, estimate, keepLastTokens, tokens } from "../src/lib/compaction";
import { textOf } from "../src/lib/msg";
import { runTools } from "../src/steps/act/run-tools";
import { openhandsCompact } from "../src/steps/compaction/openhands";
import { styles } from "../src/styles";
import { assistant, call, fakeIO, history, isSummaryRequest, run } from "./fake";

const OVERFLOW = () => assistant([], { stopReason: "error", errorMessage: "prompt is too long: 300000 tokens > 200000 maximum" });
const ctxOf = (f: ReturnType<typeof fakeIO>, extra: Partial<Ctx> = {}): Ctx =>
  ({ io: f.io, system: "sys", tools: direct, window: 16_000, turn: 1, phase: "remember", ...extra });
const outOfBand = (r: LLMRequest) => !r.tools?.length && /summarization assistant/.test(r.system ?? "");

describe("overflow recovery", () => {
  test("askInContext goes out of band when the context has overflowed", async () => {
    const f = fakeIO();
    expect(await askInContext(await history(3), "summarize", ctxOf(f, { overflow: true }))).toContain("SUMMARY");
    expect(f.world.requests.length).toBe(1);
    expect(outOfBand(f.world.requests[0]!)).toBe(true);
  });

  test("askInContext falls back to summarize when its own request overflows", async () => {
    const f = fakeIO({ respond: (r) => (r.tools?.length ? OVERFLOW() : undefined) });
    expect(await askInContext(await history(3), "summarize", ctxOf(f))).toContain("SUMMARY");
    expect(f.world.requests.map((r) => outOfBand(r))).toEqual([false, true]);
  });

  test("codex recovers from an overflow with an out-of-band summary, then stops when that does not help", async () => {
    // Every agent request overflows; summaries work.
    const f = fakeIO({ respond: (r) => (r.tools?.length && !r.options?.toolChoice ? OVERFLOW() : undefined) });
    const r = await run(styles.codex!, "t", f.io, 100_000);
    expect(r.reason).toBe("context_overflow");
    const c = f.compactions();
    expect(c.length).toBeGreaterThan(0);
    expect(c.every((e) => e.type === "compaction" && !e.error)).toBe(true);
    expect(f.world.requests.filter(isSummaryRequest).every(outOfBand)).toBe(true);
  });

  test("a compaction that returns a new but not smaller context does not spin until out of fuel", async () => {
    const same = defineCompaction({ name: "same", when: () => false, rewrite: (m) => [...m] });
    const f = fakeIO({ override: () => OVERFLOW(), fuel: 50 });
    const r = run(agent({ remember: same }), "t", f.io);
    await expect(r).resolves.toMatchObject({ reason: "context_overflow" });
    await expect(r).resolves.not.toBeInstanceOf(OutOfFuel);
  });
});

describe("usage-anchored token estimates (non-zero usage.totalTokens)", () => {
  test("tokens() anchors on the latest reply's usage", async () => {
    const f = fakeIO({ usage: true, turns: 3 });
    const r = await run(agent({}), "t", f.io);
    const last = r.messages.findLast((m) => m.role === "assistant")!;
    expect(last.role === "assistant" && last.usage.totalTokens).toBeGreaterThan(0);
    expect(tokens(r.messages)).toBeGreaterThan(estimate(r.messages)); // includes the system prompt / tools via usage
  });

  test("keepLastTokens measures each message on its own, not the whole request usage", async () => {
    const f = fakeIO({ usage: true, turns: 6 });
    const r = await run(agent({}), "t", f.io);
    const budget = estimate(r.messages.slice(-3)) + 1;
    expect(keepLastTokens(r.messages, budget).length).toBe(3);
  });

  for (const name of ["pi", "codex", "openhands", "gemini-cli", "claude-code"]) {
    test(`${name} compacts and completes with real-looking usage`, async () => {
      const f = fakeIO({ usage: true, turns: 12 });
      const r = await run(styles[name]!, "fix the bug", f.io, 16_000);
      expect(r.reason).toBe("completed");
      expect(f.compactions().length).toBeGreaterThan(0);
      expect(f.compactions().every((e) => e.type === "compaction" && !e.error)).toBe(true);
    });
  }
});

describe("openhands", () => {
  test("a previous summary is re-summarized, never kept twice", async () => {
    const f = fakeIO();
    const step = openhandsCompact({ maxSize: 12, keepFirst: 4 });
    const ctx = ctxOf(f, { window: 1_000_000 });
    let msgs: Messages = await step(await history(8), ctx);
    const isSummary = (m: Messages[number]) => m.role === "custom" && m.customType === "openhands-summary";
    expect(msgs.filter(isSummary).length).toBe(1);
    msgs = await step([...msgs, ...(await history(8)).slice(1)], ctx);
    expect(msgs.filter(isSummary).length).toBe(1);
    const second = f.world.requests.at(-1)!;
    expect(textOf(second.messages[0]!)).toContain("SUMMARY of work so far"); // the old summary was in the input
  });
});

describe("replay determinism", () => {
  test("refused calls from a length-stopped reply are stamped with the reply's timestamp", async () => {
    const reply = assistant([call("a", "write", { path: "x" })], { stopReason: "length", timestamp: 12345 });
    const f = fakeIO();
    const [r] = await runTools()(reply, ctxOf(f));
    expect(r!.timestamp).toBe(12345);
  });
});

