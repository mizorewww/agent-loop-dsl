import { describe, expect, test } from "bun:test";
import {
  agent, bounded, codemode, maskObservations, piCompact, plan, reflectOnErrors, showPlan, styles,
  type IOLog, type Program, type Run,
} from "../src/dsl";
import { assistant, fakeIO, plain, type FakeOptions } from "./fake";

async function parity(
  actual: Program,
  legacy: Program,
  fake: FakeOptions,
  runOpts: Omit<Run, "io"> = {},
) {
  const record: IOLog = [];
  const live = fakeIO({ ...fake, record });
  const want = await legacy("fix the bug", { io: live.io, ...runOpts });

  const replay = fakeIO({ ...fake, replay: record });
  const got = await actual("fix the bug", { io: replay.io, ...runOpts });

  expect(replay.events.some((e) => "replayed" in e)).toBe(true);
  expect(replay.events.every((e) => !("replayed" in e) || e.replayed)).toBe(true);
  expect(plain(got)).toEqual(plain(want));
  expect(replay.io.fuelLeft()).toBe(live.io.fuelLeft());
  expect(replay.events.map((e) => e.type)).toEqual(live.events.map((e) => e.type));
  return got;
}

describe("style parity", () => {
  test("pi with --bounded", async () => {
    const legacy = agent({ remember: piCompact() });
    const result = await parity(
      styles.pi!,
      legacy,
      { turns: 8, usage: true },
      { window: 12_000, remember: (r) => bounded(r, { limit: 0.5 }) },
    );
    expect(result.reason).toBe("completed");
  });

  test("swe-agent with --tools codemode-only", async () => {
    const legacy = agent({ view: maskObservations({ keepLast: 5 }) });
    const result = await parity(
      styles["swe-agent"]!,
      legacy,
      { turns: 7 },
      { window: 12_000, tools: codemode({ mode: "only" }) },
    );
    expect(result.reason).toBe("completed");
  });

  test("plan-execute with errors and compaction", async () => {
    const legacy = agent(() => {
      let current = "";
      return {
        init: plan((p) => (current = p)),
        view: [maskObservations({ keepLast: 8 }), showPlan(() => current)],
        remember: [piCompact(), reflectOnErrors(3)],
      };
    });
    const result = await parity(styles["plan-execute"]!, legacy, { turns: 6, toolError: true }, { window: 16_000 });
    expect(result.reason).toBe("completed");
  });

  test("none with forced overflow", async () => {
    const overflow = assistant([], { stopReason: "error", errorMessage: "prompt is too long: 300000 tokens > 200000 maximum" });
    const result = await parity(styles.none!, agent({}), { override: (k) => (k === 1 ? overflow : undefined) });
    expect(result.reason).toBe("context_overflow");
  });
});
