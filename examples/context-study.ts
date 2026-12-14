import { agent, maskObservations, messageTokens } from "../src/dsl";
import { rollingSummary } from "./rolling-summary";

const view = maskObservations({ keepLast: 5 });
const remember = rollingSummary;

export const conditions = {
  baseline: agent({}),
  mask:     agent({ view }),
  summary:  agent({ remember }),
  both:     agent({ view, remember }),
};

// Run the same scripted turns in each condition. No provider, disk tools or API key.
if (import.meta.main) {
  const { fakeIO, isSummaryRequest } = await import("../test/fake");
  const rows = [];
  for (const [condition, program] of Object.entries(conditions)) {
    const { io, world, compactions } = fakeIO({ turns: 14 });
    const result = await program("fix the bug", { io, window: 32_768 });
    const requests = world.requests.filter((r) => !isSummaryRequest(r));
    rows.push({
      condition,
      projections: compactions().filter((e) => e.phase === "view").length,
      compactions: compactions().filter((e) => e.phase === "remember").length,
      summaryCalls: world.requests.length - requests.length,
      peakInput: Math.max(...requests.map((r) => messageTokens(r.messages))),
      finalHistory: messageTokens(result.messages),
    });
  }
  console.table(rows);
}
