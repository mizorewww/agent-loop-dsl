/** swe-agent-bounded: the masked view is held to 0.9·window; the transcript is never touched. */
import { describe, expect, test } from "bun:test";
import type { Ctx } from "../src/core/types";
import { tokens } from "../src/lib/compaction";
import { textOf } from "../src/lib/msg";
import { bounded } from "../src/steps/compaction/bounded";
import { maskObservations } from "../src/steps/compaction/mask-observations";
import { direct } from "../src/steps/tools/direct";
import { styles } from "../src/styles";
import { fakeIO, history, plain, run } from "./fake";

describe("swe-agent-bounded", () => {
  test("a view projection over the limit comes back ≤ limit; the input messages are unchanged", async () => {
    const f = fakeIO();
    const ctx: Ctx = { io: f.io, system: "sys", tools: direct, window: 12_000, turn: 1, phase: "view" };
    const msgs = await history(8); // ~3k tokens per output: the last 5 unmasked are still ~15k > 0.9·12k
    const before = plain(msgs);
    const out = await bounded(maskObservations({ keepLast: 5 }), { limit: 0.9 })(msgs, ctx);
    expect(tokens(out)).toBeLessThanOrEqual(0.9 * 12_000);
    expect(out[0]).toBe(msgs[0]!);
    expect(plain(msgs)).toEqual(before);
    expect(f.events.find((e) => e.type === "bounded-fallback")).toMatchObject({ phase: "view", exceeded: false });
  });

  test("whole run: every agent request is ≤ 0.9·window, the transcript keeps every full output", async () => {
    const f = fakeIO({ turns: 12 });
    const r = await run(styles["swe-agent-bounded"]!, "fix the bug", f.io, 12_000);
    for (const req of f.world.requests) expect(tokens(req.messages)).toBeLessThanOrEqual(0.9 * 12_000);
    const outputs = r.messages.filter((m) => m.role === "toolResult");
    expect(outputs.length).toBe(12);
    expect(outputs.every((m) => !textOf(m).startsWith("Old environment") && !textOf(m).includes("truncated"))).toBe(true);
    expect(f.events.some((e) => e.type === "bounded-fallback")).toBe(true);
  });

  test("under the limit it is plain swe-agent", async () => {
    const a = fakeIO({ turns: 12 }), b = fakeIO({ turns: 12 });
    await run(styles["swe-agent-bounded"]!, "fix the bug", a.io, 1_048_576);
    await run(styles["swe-agent"]!, "fix the bug", b.io, 1_048_576);
    expect(plain(a.world.requests)).toEqual(plain(b.world.requests));
  });
});
