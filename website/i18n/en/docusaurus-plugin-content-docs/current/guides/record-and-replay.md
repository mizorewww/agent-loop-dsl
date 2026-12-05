---
id: record-and-replay
slug: /guides/record-and-replay
title: Record and Replay a Run
description: Record external IO calls to JSON and replay runs deterministically or branch into counterfactual runs.
---

Every external side effect in `agent-loop-dsl` (`llm`, `tool`, `readFile`, and `script`) passes through `guard()`. Pass `--record` to capture the full `IOLog` to disk, and `--replay` to re-run deterministically without calling the model API or executing shell commands:

```bash
# 1. Record a live run
dslh --style pi --instruction task.md --cwd ./repo --window 65536 \
  --record /tmp/trace.json --log /tmp/run-original

# 2. Replay the exact run offline (no API key or network needed while requests match)
dslh --style pi --instruction task.md --cwd ./repo --window 65536 \
  --replay /tmp/trace.json --log /tmp/run-replayed
```

## How Prefix Replay and Live Branching Work

`guard()` replays recorded results sequentially as long as each incoming `(kind, req)` matches the next finished entry in the `IOLog` (ignoring `timestamp` fields so runs recorded at different wall-clock times still match).

As soon as a request differs from the recorded entry, `guard()` switches permanently from replay mode to live execution for the rest of the run:

```bash
# Replay turns 1..k from trace.json until codex's compaction diverges from pi's,
# then call the real model and tools from that exact point onward:
dslh --style codex --instruction task.md --cwd ./repo --window 65536 \
  --replay /tmp/trace.json --record /tmp/trace-codex.json --log /tmp/run-codex
```

This makes counterfactual compaction experiments cheap and exact: two styles share identical model replies and tool outputs up to the first turn where their context rewrites produce different prompts.

## Replay Guarantees and Edge Cases

- Message helpers (`user`, `handoffMessage`, `mask`) assign monotonic logical timestamps via `stampAfter(msgs)` instead of `Date.now()`, so usage-anchored token estimates (`tokens()`) and compaction triggers fire at the exact same turn during replay.
- If a recorded run was interrupted mid-call (`SIGINT`, crash, or unhandled error), its trailing `IOLog` entry has `done: false`. Replay skips unfinished entries and goes live instead.
- A `codemode` call is logged as a `script` entry followed by `nested` tool entries (`<callId>/1`, `<callId>/2`, ...). When all entries match on replay, `guard()` does not re-execute QuickJS (avoiding drift from `Math.random()` or timing inside scripts); it emits the recorded nested `tool` events, deducts the same fuel, and returns the exact recorded script result.
- Replayed calls emit the same `llm`, `tool`, `read`, and `script` events as live calls (with `replayed: true`), so `summary.json` token, cost, and contract statistics match.

## Use `guard()` Programmatically in Tests

You can use `guard()` and a mock `World` in TypeScript tests to verify custom loops and compactions with zero network calls:

```ts title="replay-test.ts"
import { agent, guard, tally, truncate, type IOLog, type World } from "./src/dsl";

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

const recorded: IOLog = [];
const { add, stats } = tally();
const io = guard(fakeWorld, { fuel: 100, record: recorded, emit: add });

const program = agent({ remember: truncate() });
const res = await program("Say hello", { io });
console.log(res.reason, stats.llmCalls, recorded.length); // "completed" 1 1
```
