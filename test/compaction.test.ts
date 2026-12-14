import { expect, test } from "bun:test";
import {
  compaction, OutOfFuel, stampAfter, start, textOf, user, windowUsed, type IOLog,
} from "../src/dsl";
import { fakeIO, history, plain } from "./fake";

test("bound operations use the full history for timestamps and replay every external call", async () => {
  const full = await history(3);
  const record: IOLog = [];
  const policy = compaction({
    name: "checkpoint",
    when: (history) => history.length > 3,
    async rewrite(history, { summarize, note, readFile }) {
      const summary = await summarize(history.slice(0, 3), { prompt: "Keep decisions.", maxTokens: 100 });
      const file = await readFile("file.ts", { maxChars: 4 });
      return [summary, note("Continue.", "next"), ...(file ? [file] : [])];
    },
  });
  const live = fakeIO({ record });
  const result = await start("task", live).remember(full, 4, policy);
  expect(result.map((m) => m.role === "custom" && m.customType)).toEqual(["checkpoint", "next", "checkpoint-file"]);
  expect(result.map((m) => m.timestamp)).toEqual(Array(3).fill(stampAfter(full)));
  expect(textOf(result[2]!)).toBe("File: file.ts\ncont");
  expect(live.world.requests[0]!.options).toMatchObject({ toolChoice: "none", maxTokens: 100 });
  expect(record.map((entry) => entry.kind)).toEqual(["llm", "read"]);
  const replay = fakeIO({ replay: record });
  expect(plain(await start("task", replay).remember(full, 4, policy))).toEqual(plain(result));
  expect(replay.world.requests).toHaveLength(0);
  expect(replay.events.filter((e) => "replayed" in e && e.replayed)).toHaveLength(2);
  expect(replay.io.fuelLeft()).toBe(498);
});

test("a standalone summary is tool-free and missing files stay absent", async () => {
  const f = fakeIO();
  f.world.readFile = async () => undefined;
  const policy = compaction({
    name: "separate", when: () => true,
    async rewrite(history, { summarize, readFile }) {
      const summary = await summarize(history, { mode: "standalone" });
      const missing = await readFile("missing");
      return missing ? [summary, missing] : [summary];
    },
  });
  const result = await start("task", f).view([user("work")], 1, policy);
  expect(result).toHaveLength(1);
  expect(f.world.requests[0]!.tools).toBeUndefined();
  expect(f.world.requests[0]!.options?.cacheRetention).toBe("none");
  expect(f.compactions()[0]).toMatchObject({ phase: "view", name: "separate" });
});

test("a short history stays idle until recovery, which requests a standalone summary", async () => {
  const f = fakeIO();
  const full = await history(2);
  const policy = compaction({
    name: "retry", when: windowUsed(0.9),
    async rewrite(history, { summarize, overflow }) {
      return overflow ? [await summarize(history)] : history;
    },
  });
  const session = start("task", f);
  expect(await session.remember(full, 1, policy)).toBe(full);
  expect(f.events).toHaveLength(0);
  expect(await session.recover(full, 2, policy)).toHaveLength(1);
  expect(f.world.requests[0]!.tools).toBeUndefined();
  expect(f.compactions()[0]).toMatchObject({ phase: "remember", turn: 2 });
});

test("bound file reads pass the signal through and propagate cancellation and fuel exhaustion", async () => {
  const controller = new AbortController();
  const f = fakeIO();
  f.world.readFile = async (_, signal) => {
    controller.abort();
    signal?.throwIfAborted();
    return "unexpected";
  };
  const policy = compaction({
    name: "file", when: () => true,
    async rewrite(history, { readFile }) {
      const file = await readFile("a");
      return file ? [file] : history;
    },
  });
  const session = start("task", { io: f.io, signal: controller.signal });
  await expect(session.remember([session.task], 1, policy)).rejects.toMatchObject({ name: "AbortError" });
  const empty = start("task", fakeIO({ fuel: 0 }));
  await expect(empty.remember([empty.task], 1, policy)).rejects.toBeInstanceOf(OutOfFuel);
});
