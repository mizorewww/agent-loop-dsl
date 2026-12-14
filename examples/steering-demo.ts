import { guard, textOf } from "../src/dsl";
import { assistant, call, fakeWorld } from "../test/fake";
import react from "./steering";

// Offline script: request two reads, then answer with plain text.
const world = fakeWorld({
  turns: 0,
  outputLines: 1,
  override: (turn) => turn === 0 ? assistant([
    call("a", "read", { path: "a.ts" }),
    call("b", "read", { path: "b.ts" }),
  ]) : undefined,
});

const inbox: string[] = [];
const controller = new AbortController();
const io = guard(world, {
  fuel: 10,
  emit(event) {
    // Simulate user input at repeatable points, without timers.
    if (event.type === "llm" && Bun.argv.includes("--abort")) controller.abort();
    if (event.type === "tool" && event.call.id === "a") inbox.push("Compare the two files.");
  },
});

try {
  const result = await react("Read a.ts and b.ts.", { io, signal: controller.signal }, inbox);
  const next = world.requests[1]!.messages;
  console.log("Second request:", next.map((m) => m.role).join(" → "));
  console.log("Last instruction:", textOf(next.at(-1)!));
  console.log(result.reason, "after", result.turns, "turns");
} catch (error) {
  if (!controller.signal.aborted || error !== controller.signal.reason) throw error;
  console.log("Aborted before execution. Tool calls started:", world.toolCalls.length);
}
