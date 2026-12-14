import { describe, expect, test } from "bun:test";
import type { Ctx, Messages, Rewrite } from "../src/core/types";
import {
  capText, remainingTokensBelow, summarize, tokens, windowUsed,
} from "../src/lib/compaction";
import { handoffMessage, textOf, user } from "../src/lib/msg";
import { bounded } from "../src/steps/compaction/bounded";
import { direct } from "../src/steps/tools/direct";
import { styles } from "../src/styles";
import { estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { assistant, call, fakeIO, history, result, type FakeOptions } from "./fake";

const setup = (window: number, o: FakeOptions = {}) => {
  const f = fakeIO(o);
  const ctx: Ctx = { io: f.io, system: "sys", tools: direct, window, turn: 1, phase: "remember" };
  return { ...f, ctx };
};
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
