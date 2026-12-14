import { expect, test } from "bun:test";
import { rollingSummary } from "../examples/rolling-summary";
import { splitByTokens, start } from "../src/dsl";
import { fakeIO, history } from "./fake";

test("rolling summary replaces only the older work and preserves the task and recent turns", async () => {
  const { io, world, compactions } = fakeIO();
  const session = start("fix the bug", { io, window: 262_144 });
  const short = await history(4);
  expect(await session.remember(short, 4, rollingSummary)).toBe(short);
  expect(world.requests).toHaveLength(0);

  const full = await history(80);
  const [older, recent] = splitByTokens(full.slice(1), 16_000);
  const updated = await session.remember(full, 80, rollingSummary);
  expect(world.requests).toHaveLength(1);
  expect(world.requests[0]!.messages.slice(0, -1)).toEqual([full[0]!, ...older]);
  expect(updated[0]).toBe(full[0]);
  expect(updated[1]).toMatchObject({ role: "custom", customType: "rolling-summary" });
  expect(updated.slice(2)).toEqual(recent);
  expect(compactions()).toHaveLength(1);
});
