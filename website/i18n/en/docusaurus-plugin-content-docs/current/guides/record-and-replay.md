---
id: record-and-replay
slug: /guides/record-and-replay
title: Record and Replay a Run
description: Record run.io calls to JSON, replay a matching finished prefix, and switch to live execution after divergence.
---

For calls made through `run.io` (`llm`, `tool`, `readFile`, and `script`), `guard()` can record the sequence to disk and replay it later. Pass `--record` to save the `IOLog` JSON array, and `--replay` to serve recorded results while incoming requests match the recorded prefix without hitting the model API or running those tools:

```bash
# 1. Record a live run
dslh --style pi --instruction task.md --model "$DSLH_MODEL" --cwd ./repo --window 65536 \
  --record /tmp/trace.json --log /tmp/run-original

# 2. Replay the matching finished prefix (skips live model/tool calls while requests match)
dslh --style pi --instruction task.md --model "$DSLH_MODEL" --cwd ./repo --window 65536 \
  --replay /tmp/trace.json --log /tmp/run-replayed
```

> **Important limits**: `--replay` is a debugging and branching helper, **not** an offline sandbox or isolation boundary, and it does **not** promise perfect determinism for arbitrary programs. `--program` files run as trusted TypeScript, so anything done outside `run.io` is neither recorded nor intercepted; and on the first `run.io` mismatch, `guard()` immediately switches to live calls.

## Prefix Replay and Live Branching

In replay mode, `guard()` advances a sequential cursor. As long as each incoming `(kind, req)` matches the next **finished** `IOLog` entry (compared via `JSON.stringify` with all `timestamp` fields stripped), `guard()` returns the recorded `res`.

On the first mismatch, unfinished entry (`done: false`), or end of log, `guard()` **permanently leaves replay mode** and calls the live `World` for that call and every call after it:

```bash
# Reuse identical calls from trace.json until codex's compaction request diverges from pi's,
# then call the live model and tools from that point onward:
dslh --style codex --instruction task.md --model "$DSLH_MODEL" --cwd ./repo --window 65536 \
  --replay /tmp/trace.json --record /tmp/trace-codex.json --log /tmp/run-codex
```

### Earlier File Side Effects Are Not Replayed

Replaying an `io.tool` call returns its recorded `ToolResult` **without re-running `bash`, `edit`, or `write` and without reproducing earlier file changes in `--cwd`**.

So if a run diverges and switches to live execution:

- Live tool calls and `io.readFile` see whatever files are actually on disk in `--cwd`, not the filesystem state those skipped tool calls would have produced.
- Live branching works directly against the same directory when the replayed prefix only read files; if earlier turns edited or created files, restore `--cwd` to the branch-point snapshot first.

## History vs. Model Input vs. Recorded IO

Three distinct layers matter when inspecting a trace or debugging a divergence:

- **Recorded IO (`IOLog`)**: Only the `guard()`-metered `run.io` calls (`llm` stores `LLMRequest`, `tool` and `script` store `ToolCall`, `read` stores the path, plus `res`, `done`, and `nested`). It does **not** store in-memory `messages` rewrites, `io.emit` events, or disk state.
- **History (`messages`)**: The in-memory conversation array carried across turns by your `Program` (updated by `remember` or your loop code).
- **Model input**: The `LLMRequest` actually sent to a single `io.llm` call (such as a `view`-filtered `context` or a compaction summary prompt). Replay matches whenever two runs send the same `LLMRequest` (ignoring `timestamp`) at that point.

## Replay Details and Edge Cases

- **Timestamps and non-determinism**: Built-in message helpers (`user`, `handoffMessage`, `mask`) assign monotonic timestamps via `stampAfter(msgs)` instead of `Date.now()`, keeping `tokens()` estimates and compaction triggers aligned across replays of built-in styles. Custom `Program` code that uses `Date.now()`, `Math.random()`, unstable object key order, or direct disk/env reads outside `run.io` can still diverge and go live.
- **Unfinished entries**: If a recorded run was interrupted mid-call (`SIGINT` or an error), that entry has `done: false` and never matches; replay goes live instead. Also note that `dslh` writes `--record` in `finally`, so a hard kill (`SIGKILL`) or crash will not write the file.
- **`codemode` scripts**: An `io.script` call is logged as a `script` entry (`nested: N`) followed by `N` nested `tool` entries (`<callId>/1` .. `<callId>/N`). Only when the `script` entry and all `N` finished nested entries match does `guard()` skip QuickJS, re-emit the nested `tool` events, deduct the same `fuel` (`1 + N`), and return the recorded script result; otherwise it runs the script live in QuickJS.
- **Stats and events**: Replayed `llm`, `tool`, `read`, and `script` calls still deduct `fuel` and emit events with `replayed: true` (using the recorded `usage` and `cost`), so `tally()` call/token/cost totals match across the replayed prefix, while CLI wall-clock `durationMs` and `events.jsonl` `t` timestamps reflect the replay run itself. `io.emit` events (`turn`, `compaction`, etc.) are not stored in `IOLog`; the program emits them fresh as it runs.
- **CLI startup**: `dslh --replay` still resolves `--model` at startup (endpoint models still need `--base-url`/`--context-window`/`--max-tokens` or env vars), and will make real network calls as soon as anything diverges.

## Use `guard()` Programmatically in Tests

For tests that must **never** hit the network or run shell commands, do not rely on `--replay` for isolation — pass a mock `World` to `guard()` that throws if a live call happens. This works for any `Program` (explicit loop or `agent(spec)`):

```ts title="replay-test.ts"
import { guard, tally, user, type IOLog, type Program, type World } from "./src/dsl";

const fakeWorld: World = {
  model: { contextWindow: 16_384, maxTokens: 4_096, reasoning: false } as World["model"],
  tools: [],
  async llm(req) {
    return {
      role: "assistant",
      content: [{ type: "text", text: `Echo (${req.messages.length} msgs)` }],
      stopReason: "stop",
      model: "fake",
      provider: "fake",
      api: "openai-completions",
      usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      timestamp: 1,
    };
  },
  async tool() { throw new Error("no tools declared"); },
  async readFile() { return undefined; },
};

const echoProgram: Program = async (task, { io }) => {
  const messages = [user(task)];
  const reply = await io.llm({ messages });
  return { messages: [...messages, reply], turns: 1, reason: "completed" };
};

// 1. Record a run against fakeWorld
const recorded: IOLog = [];
const run1 = tally();
const res1 = await echoProgram("Say hello", {
  io: guard(fakeWorld, { fuel: 100, record: recorded, emit: run1.add }),
});
console.log(res1.reason, run1.stats.llmCalls, recorded.length); // "completed" 1 1

// 2. Replay offline against a World that fails if any live call occurs
const offlineWorld: World = {
  ...fakeWorld,
  async llm() { throw new Error("unexpected live llm call"); },
};
const run2 = tally();
const res2 = await echoProgram("Say hello", {
  io: guard(offlineWorld, { fuel: 100, replay: recorded, emit: run2.add }),
});
console.log(res2.reason, run2.stats.llmCalls); // "completed" 1
```
