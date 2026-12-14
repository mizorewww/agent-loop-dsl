import { expect, test } from "bun:test";
import { observeTriggers } from "../examples/trigger-study";

test("usage from the projected request can change a history trigger on the same tool trajectory", async () => {
  const plain = await observeTriggers("summary", false);
  const masked = await observeTriggers("both", false);
  expect(masked.checks).toEqual(plain.checks);
  expect(masked.summaryTurns).toEqual(plain.summaryTurns);

  const summary = await observeTriggers("summary", true);
  const both = await observeTriggers("both", true);
  const first = summary.summaryTurns[0]!;
  const before = summary.checks.find((c) => c.turn === first)!;
  const projected = both.checks.find((c) => c.turn === first)!;
  expect(projected.retained).toBe(before.retained);
  expect(before.triggerEstimate).toBeGreaterThan(32_768 * 0.8);
  expect(projected.triggerEstimate).toBeLessThanOrEqual(32_768 * 0.8);
  expect(both.summaryCalls).toBeLessThan(summary.summaryCalls);
});
