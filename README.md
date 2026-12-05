# agent-loop-dsl

A small TypeScript DSL for agent loops, built on [pi-sdk](https://github.com/earendil-works/pi). Context compaction is one part of the loop. `dslh` is a single binary that runs one task with a chosen loop style (pi, Codex, Claude Code, SWE-agent, Gemini CLI, OpenHands, plan-execute) and logs every model call, tool call and compaction.

## Idea

Everything is a `Step = (s: State, io: IO) => Promise<State>`: a compaction, a turn, and the whole agent are all Steps.

A turn has five roles, and each role is itself a Step:

```
view → think → act → remember → next
```

- **view** sets `s.context`, which is what the model sees this turn. Non-destructive compaction lives here, for example SWE-agent observation masking.
- **think** calls the model.
- **act** runs the tools.
- **remember** writes into `s.messages`. Destructive compaction lives here (`history_t = f(history_{t-1})`), for example the pi, Codex and Claude Code summaries.
- **next** decides whether to stop.

Safety comes from capabilities, not syntax:

- A program reaches the world only through `io` (`llm`, `tool`).
- Every io call burns fuel, so any program terminates.
- Every io call can be recorded and replayed: a replay serves recorded results until the program diverges.

Messages are pi's own `AgentMessage` types. pi-sdk does the actual work:

- pi-ai runs the model calls (openai-completions API, pointed at Ollama).
- pi-coding-agent supplies the tools (read/bash/edit/write), and pi-agent-core's `runToolCall` executes them.
- pi supplies token estimates, `findCutPoint` and `generateSummary`.

All of that is in one file, `src/pi.ts`.

## Layout

```
src/core/      types, combinators (pipe/when/loop/branch), run + fuel + record/replay   (~90 LOC)
src/loop.ts    turn() and agent(), nothing else
src/steps/     one file per step: init/ view/ think/ act/ remember/ next/
src/styles/    one file per style; each is just imports + a composition
src/lib/       tiny helpers (message utils, summarize call, compaction wrapper)
src/pi.ts      the only runtime dependency on pi-sdk
src/cli.ts     dslh
test/          offline tests with a scripted fake IO
```

## Run

```sh
bun install
bun run typecheck && bun test
export OLLAMA_API_KEY=...  OLLAMA_BASE_URL=https://ollama.com/v1
bun src/cli.ts --style pi --instruction task.md --cwd ./repo --window 65536 --log runs/pi
```

Flags:

```
dslh --style <pi|codex|claude-code|swe-agent|gemini-cli|openhands|plan-execute> | --program <file.ts>
     --instruction <file> [--model glm-5.3-flash] [--window 131072] [--fuel 1000]
     [--log <dir>] [--cwd <dir>] [--base-url URL] [--record <file>] [--replay <file>]
```

- `--window` sets the *artificial* context window that compaction triggers use.
- Exit code is 0 when the agent finishes, 2 when it runs out of fuel, and 1 on any other error.
- `<log>/events.jsonl` has one line per llm, tool or compaction event. `<log>/summary.json` holds the totals.

Build standalone binaries (no `node_modules` needed at runtime):

```sh
bun run build         # dist/dslh (native)
bun run build:linux   # dist/dslh-linux-x64, dist/dslh-linux-arm64 (glibc)
```

## Write a style

A style is a composition of steps. Here is `src/styles/pi.ts`:

```ts
export default agent({
  init: systemPrompt(),
  view: identity,
  think: llm,
  act: runTools(),
  remember: pipe(append, piCompact()),
  next: noToolCalls,
});
```

To try a new loop without rebuilding, pass a file with `--program`. Its `program(dsl)` export receives the whole DSL, so the compiled binary can load it with no imports:

```ts
export const program = (d) => d.agent({
  init: d.systemPrompt(), view: d.maskObservations(3), think: d.llm, act: d.runTools(),
  remember: d.pipe(d.append, d.truncate({ threshold: 0.7 })), next: d.noToolCalls,
});
```

To add a new step, write one file that exports a `Step` (or a small factory that returns one). For a destructive compaction, wrap the rewrite with `compaction(kind, trigger, rewrite)` so that it is logged.
