import { expect, test } from "bun:test";
import { OutOfFuel, tally, type IOLog } from "../src/core/run";
import pi from "../src/styles/pi";
import { fakeIO, plain, run } from "./fake";

test("fuel stops an agent that never stops", async () => {
  const { io } = fakeIO({ turns: 1e9, fuel: 30 });
  await expect(run(pi, "loop forever", io)).rejects.toBeInstanceOf(OutOfFuel);
  expect(io.fuelLeft()).toBe(0);
});

test("replay reproduces a run without touching the world, with the same stats", async () => {
  const record: IOLog = [];
  const live = fakeIO({ record });
  const a = await run(pi, "task", live.io, 8000);
  const dead = { ...live.world, llm: () => { throw new Error("live llm"); }, tool: () => { throw new Error("live tool"); } };
  const replay = fakeIO({ world: dead, replay: record });
  const b = await run(pi, "task", replay.io, 8000);
  expect(plain(b.messages)).toEqual(plain(a.messages));
  expect(b.turns).toBe(a.turns);

  const stats = (events: typeof live.events) => { const t = tally(); events.forEach(t.add); return t.stats; };
  expect(stats(live.events).compactions.length).toBeGreaterThan(0);
  expect(plain(stats(replay.events))).toEqual(plain(stats(live.events)));
  expect(replay.events.filter((e) => e.type === "llm").every((e) => e.type === "llm" && e.replayed)).toBe(true);
});

test("replay goes live once the program diverges", async () => {
  const record: IOLog = [];
  await run(pi, "task", fakeIO({ record }).io);
  const live = fakeIO({ replay: record });
  await run(pi, "a different task", live.io);
  expect(live.world.requests.length).toBeGreaterThan(0);
});
