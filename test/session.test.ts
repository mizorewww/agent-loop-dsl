import { expect, test } from "bun:test";
import { start } from "../src/dsl";
import { fakeIO } from "./fake";

test("execute uses first query context and emits one explicit turn", async () => {
  const { io, world, events } = fakeIO({ turns: 1 });
  let toolMessages: unknown;
  const executeTool = world.tool.bind(world);
  world.tool = (call, ctx, signal) => {
    toolMessages = ctx.messages;
    return executeTool(call, ctx, signal);
  };

  const session = start("task", { io });
  const ctxA = [session.task];
  const ctxB = [session.task, session.task];
  const first = await session.query(ctxA);
  await session.query(ctxB);
  expect(world.requests.map((r) => r.messages)).toEqual([ctxA, ctxB]);
  expect(events.filter((e) => e.type === "turn")).toHaveLength(0);

  expect(await session.execute(first, ctxA, 7)).toHaveLength(1);
  expect(toolMessages).toEqual([...ctxA, first]);
  expect(events.filter((e) => e.type === "turn")).toEqual([expect.objectContaining({ turn: 7 })]);
});

test("sessions stay isolated on shared IO and ask takes no actions", async () => {
  const { io, world, events } = fakeIO({ turns: 1 });
  const a = start("task A", { io });
  const b = start("task B", { io });
  const fuel0 = io.fuelLeft();
  const replyA = await a.query([a.task]);
  await a.execute(replyA, [a.task], 1);
  const fuel1 = io.fuelLeft();

  const histB = [b.task];
  expect(await b.ask(histB, "Summarize into a brief summary")).toContain("SUMMARY of work so far");
  expect(world.toolCalls).toHaveLength(1);
  expect(events.filter((e) => e.type === "turn")).toHaveLength(1);
  const fuel2 = io.fuelLeft();

  await b.query(histB);
  expect(b.task).not.toEqual(a.task);
  expect(world.requests[0]?.messages).toEqual([a.task]);
  expect(world.requests.at(-1)?.messages).toEqual([b.task]);
  expect(fuel1).toBe(fuel0 - 2);
  expect(fuel2).toBe(fuel1 - 1);
  expect(io.fuelLeft()).toBe(fuel2 - 1);
});

test("bind a projection and a history policy once, keeping the CLI wrapper across recovery", async () => {
  const { io } = fakeIO();
  const phases: string[] = [];
  let wraps = 0;
  const session = start("task", {
    io,
    remember: (rewrite) => {
      wraps++;
      return rewrite;
    },
  }, {
    view: (history) => history.slice(0, 1),
    remember: [(history, ctx) => {
      phases.push(`${ctx.phase} ${ctx.turn} ${ctx.overflow ? "retry" : "normal"}`);
      return history.slice(0, 1);
    }],
  });
  const history = [session.task, session.task];
  expect(await session.view(history, 1)).toEqual([session.task]);
  expect(await session.view(history, 1, [])).toBe(history);
  expect(await session.remember(history, 1)).toEqual([session.task]);
  expect(await session.recover(history, 2)).toEqual([session.task]);
  expect(wraps).toBe(1);
  expect(phases).toEqual(["remember 1 normal", "remember 2 retry"]);
  expect(await session.remember(history, 3, [])).toBe(history);
  expect(await session.recover(history, 4, [])).toBeUndefined();
  expect(await session.remember(history, 5)).toEqual([session.task]);
});
