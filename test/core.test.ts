import { expect, test } from "bun:test";
import { guard, initState, loop, OutOfFuel, pipe, run, when, branch, type IOLog, type Step } from "../src/core";
import pi from "../src/styles/pi";
import { fakeIO, plain } from "./fake";

const inc: Step = async (s) => ({ ...s, turn: s.turn + 1 });

test("pipe / when / branch compose steps", async () => {
  const io = fakeIO();
  const s = await pipe(inc, when((s) => s.turn === 1, inc), when((s) => s.turn === 99, inc), branch((s) => String(s.turn), { "2": inc }))(initState("t"), io);
  expect(s.turn).toBe(3);
});

test("fuel stops an infinite loop", async () => {
  const forever: Step = async (s, io) => { await io.llm({ messages: s.messages }); return s; };
  const io = guard(fakeIO(), { fuel: 5 });
  await expect(run(loop(forever), "t", io)).rejects.toBeInstanceOf(OutOfFuel);
  expect(io.fuelLeft()).toBe(0);
});

test("replay reproduces a run without touching the world", async () => {
  const record: IOLog = [];
  const a = await run(pi, "task", guard(fakeIO({ window: 8000 }), { fuel: 100, record }));
  const dead = { ...fakeIO({ window: 8000 }), llm: () => { throw new Error("live llm"); }, tool: () => { throw new Error("live tool"); } };
  const b = await run(pi, "task", guard(dead, { fuel: 100, replay: record }));
  expect(plain(b.messages)).toEqual(plain(a.messages));
  expect(b.turn).toBe(a.turn);
  expect(a.mem.compactions).toBeGreaterThan(0);
});

test("replay goes live once the program diverges", async () => {
  const record: IOLog = [];
  await run(pi, "task", guard(fakeIO(), { fuel: 100, record }));
  const live = fakeIO();
  await run(pi, "a different task", guard(live, { fuel: 100, replay: record }));
  expect(live.requests.length).toBeGreaterThan(0);
});
