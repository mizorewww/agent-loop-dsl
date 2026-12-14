import { expect, test } from "bun:test";
import { conditions } from "../examples/context-study";
import { hybrid } from "../examples/hybrid";
import { maskOldResults, start, textOf, user, type Program } from "../src/dsl";
import { fakeIO, history, isSummaryRequest, plain } from "./fake";

test("the four conditions separate what the model sees from what the agent keeps", async () => {
  async function measure(program: Program) {
    const { io, world, compactions } = fakeIO({ turns: 14 });
    const result = await program("fix the bug", { io, window: 32_768 });
    const projections = compactions().filter((e) => e.phase === "view");
    const summaries = world.requests.filter(isSummaryRequest);
    return { history: plain(result.messages), projected: projections.length > 0, summarized: summaries.length > 0 };
  }
  const baseline = await measure(conditions.baseline);
  const mask = await measure(conditions.mask);
  const summary = await measure(conditions.summary);
  const both = await measure(conditions.both);
  expect([baseline, mask, summary, both].map((r) => [r.projected, r.summarized]))
    .toEqual([[false, false], [true, false], [false, true], [true, true]]);
  expect(mask.history).toEqual(baseline.history);
  expect(both.history).toEqual(summary.history);
  expect(summary.history.length).toBeLessThan(baseline.history.length);
});

test("masking keeps short histories intact even when called without a trigger", async () => {
  const short = await history(4);
  expect(maskOldResults(short, { keepLast: 5 })).toBe(short);
  expect(maskOldResults(short, { keepFirst: 2, keepLast: 3 })).toBe(short);
});

test("hybrid can recover when the provider rejects an input below the local target", async () => {
  const { io, world } = fakeIO();
  const session = start("task", { io, window: 262_144 }, { remember: hybrid });
  const full = await history(12);
  const masked = maskOldResults(full, { keepLast: 5 });
  const historyWithDetails = [...masked, user("details ".repeat(1_800), masked)];
  const recovered = await session.recover(historyWithDetails, 12);
  expect(world.requests).toHaveLength(1);
  expect(recovered?.[0]).toBe(full[0]);
  expect(textOf(recovered![1]!)).toContain("SUMMARY");
});

test("hybrid skips the summary when masking is enough and pays for one otherwise", async () => {
  const { io, world } = fakeIO();
  const session = start("task", { io, window: 32_768 }, { remember: hybrid });
  const full = await history(12);
  const masked = await session.remember(full, 12);
  expect(masked).toEqual(maskOldResults(full, { keepLast: 5 }));
  expect(world.requests).toHaveLength(0);

  const long = [...full, user("details ".repeat(1_800), full)];
  const compressed = await session.remember(long, 13);
  expect(world.requests).toHaveLength(1);
  expect(compressed[0]).toBe(full[0]);
  expect(textOf(compressed[1]!)).toContain("SUMMARY");
  expect(compressed.at(-1)).toBe(long.at(-1));
});
