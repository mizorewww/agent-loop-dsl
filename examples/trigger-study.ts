// Does masking change when a rolling summary runs? Keep the tool trajectory fixed.
import { messageTokens, tokens } from "../src/dsl";
import { fakeIO, fakeWorld, isSummaryRequest } from "../test/fake";
import { conditions } from "./context-study";

function scriptedModel(reportUsage: boolean) {
  const world = fakeWorld({ turns: 14 });
  // Reserve space between replies for the policy's inserted messages.
  let clock = 0;
  const tool = world.tool;
  world.tool = async (call, context) => ({ ...await tool(call, context), timestamp: ++clock });

  // Count this request from scratch. Reusing an earlier reply's usage would
  // count the old prompt overhead again and hide the effect of masking.
  const answer = world.llm;
  world.llm = async (request) => {
    clock += 10;
    const reply = { ...await answer(request), timestamp: clock };
    if (!reportUsage) return reply;
    const input = messageTokens(request.messages) + 1_500; // system and tool declarations
    const output = 50;
    return { ...reply, usage: { ...reply.usage, input, output, totalTokens: input + output } };
  };
  return world;
}

export async function observeTriggers(condition: "summary" | "both", reportUsage: boolean) {
  const world = scriptedModel(reportUsage);
  const { io, compactions } = fakeIO({ world });
  const checks: { turn: number; retained: number; triggerEstimate: number }[] = [];

  await conditions[condition]("fix the bug", {
    io,
    window: 32_768,
    remember: (policy) => (history, ctx) => {
      checks.push({ turn: ctx.turn, retained: messageTokens(history), triggerEstimate: tokens(history) });
      return policy(history, ctx);
    },
  });

  const summaryTurns = compactions().filter((e) => e.phase === "remember").map((e) => e.turn);
  const summaryCalls = world.requests.filter(isSummaryRequest).length;
  return { checks, summaryTurns, summaryCalls };
}

if (import.meta.main) {
  const rows = [];
  for (const reportUsage of [false, true]) {
    for (const condition of ["summary", "both"] as const) {
      const { checks, summaryTurns, summaryCalls } = await observeTriggers(condition, reportUsage);
      const turnEight = checks.find((check) => check.turn === 8);
      rows.push({ reportUsage, condition, ...turnEight, summaryTurns: summaryTurns.join(", "), summaryCalls });
    }
  }
  console.table(rows);
}
