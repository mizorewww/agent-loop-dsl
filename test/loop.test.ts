import { describe, expect, test } from "bun:test";
import { agent } from "../src/agent";
import { defineCompaction } from "../src/lib/compaction";
import { truncate } from "../src/steps/compaction/truncate";
import { textOf } from "../src/lib/msg";
import type { Messages } from "../src/core/types";
import { assistant, fakeIO, fakeWorld, run } from "./fake";

describe("loop", () => {
  test("stop is checked before remember: the final turn is never compacted", async () => {
    const seen: number[] = [];
    const always = defineCompaction({ name: "always", when: () => true, rewrite: (m, ctx) => { seen.push(ctx.turn); return [...m]; } });
    const { io, compactions } = fakeIO({ turns: 2 });
    const r = await run(agent({ remember: always }), "t", io);
    expect(r.turns).toBe(3);
    expect(seen).toEqual([1, 2]); // not 3
    expect(compactions().length).toBe(2);
    expect(r.messages.at(-1)!.role).toBe("assistant");
    expect(textOf(r.messages.at(-1)!)).toBe("All done.");
  });

  test("the same Rewrite is a projection in view and destructive in remember", async () => {
    const shrink = truncate({ threshold: 0.3, target: 0.1 });
    const toolResults = (m: Messages) => m.filter((x) => x.role === "toolResult").length;

    const v = fakeIO({ turns: 8 });
    const inView = await run(agent({ view: shrink }), "t", v.io, 10_000);
    expect(toolResults(inView.messages)).toBe(8); // transcript untouched
    expect(toolResults(v.world.requests.at(-1)!.messages)).toBeLessThan(8); // the model saw less
    expect(v.compactions().every((e) => e.type === "compaction" && e.phase === "view")).toBe(true);
    expect(v.compactions().length).toBeGreaterThan(0);

    const r = fakeIO({ turns: 8 });
    const inRemember = await run(agent({ remember: shrink }), "t", r.io, 10_000);
    expect(toolResults(inRemember.messages)).toBeLessThan(8); // transcript rewritten
    expect(r.compactions().every((e) => e.type === "compaction" && e.phase === "remember")).toBe(true);
  });

  test("a context overflow compacts instead of retrying", async () => {
    const overflow = assistant([], { stopReason: "error", errorMessage: "prompt is too long: 300000 tokens > 200000 maximum" });
    const o = fakeIO({ turns: 4, override: (k) => (k === 3 ? overflow : undefined) });
    const r = await run(agent({ remember: truncate({ threshold: 0.99, target: 0.05 }) }), "t", o.io, 100_000);
    expect(r.reason).toBe("completed");
    expect(o.compactions().length).toBe(1); // forced although under the threshold
    expect(r.messages.some((m) => m.role === "assistant" && m.stopReason === "error")).toBe(false);
  });

  test("guard delegates overflow detection to the original world", async () => {
    const world = {
      ...fakeWorld({ turns: 0 }),
      rejectRequest: true,
      isOverflow() { return this.rejectRequest; },
    };
    const { io } = fakeIO({ world });
    const result = await run(agent({}), "task", io);
    expect(result.reason).toBe("context_overflow");
    expect(result.messages).toHaveLength(1);
  });

  test("an overflow that nothing can shrink ends the run", async () => {
    const overflow = assistant([], { stopReason: "error", errorMessage: "prompt is too long: 300000 tokens > 200000 maximum" });
    const r = await run(agent({}), "t", fakeIO({ override: () => overflow }).io);
    expect(r.reason).toBe("context_overflow");
  });

  test("agent(() => spec) gives each run fresh closure state", async () => {
    const p = agent(() => { let n = 0; return { stop: () => ++n === 2 }; });
    expect((await run(p, "t", fakeIO().io)).turns).toBe(2);
    expect((await run(p, "t", fakeIO().io)).turns).toBe(2);
  });
});
