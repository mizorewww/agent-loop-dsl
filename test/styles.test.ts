import { describe, expect, test } from "bun:test";
import { guard, run } from "../src/core";
import { styles } from "../src/styles";
import { textOf } from "../src/lib/msg";
import { fakeIO } from "./fake";

const destructive = ["pi", "codex", "claude-code", "gemini-cli", "openhands", "plan-execute"];

describe("styles on a scripted agent", () => {
  for (const [name, main] of Object.entries(styles)) {
    test(`${name}: completes; compaction ${destructive.includes(name) ? "fires" : "never fires"} with a small window`, async () => {
      const io = fakeIO({ window: 12_000, turns: 12 });
      const s = await run(main, "fix the bug", guard(io, { fuel: 200 }));
      expect(s.done).toBe(true);
      expect(s.reason).toBe("completed");
      const compactions = io.events.filter((e) => e.event === "compaction").length;
      if (destructive.includes(name)) expect(compactions).toBeGreaterThan(0);
      else expect(compactions).toBe(0);
    });
    test(`${name}: no compaction with a huge window`, async () => {
      const io = fakeIO({ window: 1_048_576, turns: 12 });
      await run(main, "fix the bug", guard(io, { fuel: 200 }));
      expect(io.events.filter((e) => e.event === "compaction").length).toBe(0);
    });
  }

  test("swe-agent masks only in the view: transcript keeps every output, requests see them elided", async () => {
    const io = fakeIO({ window: 12_000, turns: 12 });
    const s = await run(styles["swe-agent"]!, "fix the bug", guard(io, { fuel: 200 }));
    expect(s.messages.filter((m) => m.role === "toolResult" && textOf(m).startsWith("Old environment")).length).toBe(0);
    const lastReq = io.requests.at(-1)!;
    expect(lastReq.messages.filter((m) => m.role === "toolResult" && textOf(m).startsWith("Old environment")).length).toBe(12 - 1 - 5);
  });

  test("fuel bounds a style that never stops", async () => {
    const io = fakeIO({ turns: 1e9 });
    await expect(run(styles.pi!, "loop forever", guard(io, { fuel: 30 }))).rejects.toThrow("fuel exhausted");
  });
});
