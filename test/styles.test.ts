import { describe, expect, test } from "bun:test";
import { styles } from "../src/styles";
import { textOf } from "../src/lib/msg";
import { fakeIO, run } from "./fake";

const destructive = ["pi", "codex", "claude-code", "gemini-cli", "plan-execute", "pi-codemode", "truncate"];
const never = ["none"]; // the no-compaction reference arm

describe("styles on a scripted agent", () => {
  for (const [name, main] of Object.entries(styles)) {
    test(`${name}: completes; compacts ${never.includes(name) ? "never" : destructive.includes(name) ? "destructively" : "only in view"} with a small window`, async () => {
      const f = fakeIO({ turns: 12 });
      const r = await run(main, "fix the bug", f.io, 12_000);
      expect(r.reason).toBe("completed");
      const phases = f.compactions().map((e) => e.type === "compaction" && e.phase);
      if (never.includes(name)) expect(phases.length).toBe(0);
      else if (destructive.includes(name)) expect(phases).toContain("remember");
      else expect(phases.length > 0 && phases.every((p) => p === "view")).toBe(true);
      expect(f.compactions().every((e) => e.type === "compaction" && !e.error)).toBe(true);
    });
    test(`${name}: no compaction with a huge window`, async () => {
      const f = fakeIO({ turns: 12 });
      await run(main, "fix the bug", f.io, 1_048_576);
      expect(f.compactions().filter((e) => e.type === "compaction" && e.phase === "remember").length).toBe(0);
    });
  }

  test("swe-agent masks only in the view: transcript keeps every output, requests see them elided", async () => {
    const f = fakeIO({ turns: 12 });
    const r = await run(styles["swe-agent"]!, "fix the bug", f.io, 12_000);
    const old = (m: { role: string }) => m.role === "toolResult" && textOf(m as never).startsWith("Old environment");
    expect(r.messages.filter(old).length).toBe(0);
    expect(f.world.requests.at(-1)!.messages.filter(old).length).toBe(12 - 5);
  });
});
