import { expect, test } from "bun:test";
import { tally } from "../src/core/run";
import { styles } from "../src/styles";
import { fakeIO, run } from "./fake";

const stats = (events: ReturnType<typeof fakeIO>["events"]) => { const t = tally(); events.forEach(t.add); return t.stats; };

test("none never compacts; with a large window it keeps every message", async () => {
  const f = fakeIO({});
  const r = await run(styles.none!, "task", f.io, 1_000_000);
  expect(stats(f.events).compactions.length).toBe(0);
  expect(r.messages.length).toBeGreaterThan(2);
});

test("truncate compacts without any extra LLM call and keeps the task first", async () => {
  const f = fakeIO({});
  const r = await run(styles.truncate!, "task", f.io, 8000);
  const s = stats(f.events);
  expect(s.compactions.length).toBeGreaterThan(0);
  expect(f.world.requests.length).toBe(r.turns); // one request per turn, none for compaction
  expect(r.messages[0]!.role).toBe("user");
});
