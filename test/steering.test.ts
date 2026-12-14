import { expect, test } from "bun:test";
import react from "../examples/steering";
import { textOf } from "../src/dsl";
import { assistant, call, fakeIO, tool } from "./fake";

test("steering during the first read preserves both calls and their results", async () => {
  const inbox: string[] = [];
  const { io, world } = fakeIO({
    turns: 0,
    tools: [tool("read", { executionMode: "sequential" })],
    override: (turn) => turn === 0 ? assistant([
      call("a", "read", { path: "a.ts" }),
      call("b", "read", { path: "b.ts" }),
    ]) : undefined,
  });
  const read = world.tool;
  world.tool = async (c, ctx, signal) => {
    if (c.id === "a") inbox.push("Compare the files.");
    return read(c, ctx, signal);
  };

  const result = await react("Read both files.", { io }, inbox);
  expect(result.turns).toBe(2);
  expect(world.toolCalls.map((c) => c.id)).toEqual(["a", "b"]);
  const next = world.requests[1]!.messages;
  expect(next.map((m) => m.role === "toolResult" ? m.toolCallId : m.role))
    .toEqual(["user", "assistant", "a", "b", "user"]);
  expect(textOf(next.at(-1)!)).toBe("Compare the files.");
});

test("pending instructions keep text-only replies going, one instruction per request", async () => {
  const inbox: string[] = [];
  const { io, world } = fakeIO({
    turns: 0,
    override(turn) {
      if (turn === 0) inbox.push("First", "Second");
      return undefined;
    },
  });
  const result = await react("Start", { io }, inbox);
  expect(result.reason).toBe("completed");
  expect(world.requests.map((r) => textOf(r.messages.at(-1)!))).toEqual(["Start", "First", "Second"]);
  expect(result.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user", "assistant"]);
});

test("input during remember reaches the very next query", async () => {
  const inbox: string[] = [];
  const { io, world } = fakeIO({ turns: 1 });
  await react("Start", {
    io,
    remember: (rewrite) => async (history, ctx) => {
      inbox.push("Check tests.");
      return rewrite(history, ctx);
    },
  }, inbox);
  expect(textOf(world.requests[1]!.messages.at(-1)!)).toBe("Check tests.");
});

test("abort during query prevents tool execution even if the model returns a call", async () => {
  const controller = new AbortController();
  const { io, world } = fakeIO({
    override() {
      controller.abort();
      return undefined;
    },
  });
  await expect(react("Start", { io, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  expect(world.toolCalls).toHaveLength(0);
});

test("abort during a tool stops the loop before another query", async () => {
  const controller = new AbortController();
  const { io, world } = fakeIO({ turns: 1 });
  const execute = world.tool;
  world.tool = async (c, ctx, signal) => {
    controller.abort();
    return execute(c, ctx, signal);
  };
  await expect(react("Start", { io, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  expect(world.requests).toHaveLength(1);
});
