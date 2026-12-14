# agent-loop-dsl

Write a coding agent as a TypeScript loop. The loop shows what the model sees, which tools run, what stays in history, and when to stop. `dslh` runs your loop or one of 11 built-in styles and logs the calls and compactions.

Start with [the plain loop](src/styles/none.ts), then compare [masking old outputs](src/styles/swe-agent.ts) and [summarizing history](src/styles/pi.ts). The explicit control flow takes inspiration from [mini-swe-agent](https://github.com/SWE-agent/mini-swe-agent). [Pi](https://github.com/earendil-works/pi) provides model and tool support.

## Read one loop

An agent is a plain TypeScript `Program` with an explicit loop. From the repository root:

```ts
import { start, toolCalls, type Program } from "./src/dsl";

const main: Program = async (task, run) => {
  const session = start(task, run);
  let history = [session.task];

  for (let turn = 1; ; turn++) {
    const reply = await session.query(history);
    if (session.isOverflow(reply)) {
      const smaller = await session.recover(history, turn);
      if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
      history = smaller;
      continue;
    }

    const results = await session.execute(reply, history, turn);
    history = [...history, reply, ...results];
    if (toolCalls(reply).length === 0) {
      return { messages: history, turns: turn, reason: "completed" };
    }
  }
};

export default main;
```

Follow the normal path first. `query` asks the model for a reply. `execute` runs the requested tools and records a turn, even if the reply contains only text. The loop appends the reply and results to `history`. A reply with no tool calls ends the loop. To require passing tests, [check them before returning](website/i18n/en/docusaurus-plugin-content-docs/current/changing-the-loop.md).

When the provider reports an input overflow, the loop skips tool execution. `recover` allows at most two consecutive retries and only if the history shrinks. Here there is no compaction policy, so recovery normally returns `undefined`. Try `--bounded 0.8` to enable a fallback.

## Steer or stop a running loop

In the [ReAct example](examples/steering.ts), a new instruction goes into a per-run queue. The current tool batch finishes, then the next request gets one queued message. A text-only reply ends the loop only when the queue is empty. To cancel the run, the caller uses `AbortController` through `run.signal`.

Try [the offline demo](examples/steering-demo.ts) from the repository root. It uses a scripted model and tools.

```bash
bun examples/steering-demo.ts          # two read results, then the new instruction
bun examples/steering-demo.ts --abort  # cancel before either read starts
```

## What should the model see next?

`history` carries messages between turns. `context` is what you send on this turn. You can change either with a `Rewrite`.

```ts
type Rewrite = (msgs: Messages, ctx: Ctx) => Messages | Promise<Messages>;
```

**Change just this request.** In [swe-agent](src/styles/swe-agent.ts), `maskObservations` replaces older tool results with short placeholders. Use the same `context` for the model and tools, then append to the original `history`.

```ts
const context = await session.view(history, turn, mask);
const reply = await session.query(context);
// Handle overflow as above.
const results = await session.execute(reply, context, turn);
history = [...history, reply, ...results];
```

**Change future requests too.** In [pi](src/styles/pi.ts), the loop gets a `compact` policy from `piCompact()`. After a turn that requests tools, the loop replaces its history.

```ts
history = await session.remember(history, turn, compact);
```

In the overflow branch, pass the same policy to `session.recover(history, turn, compact)`. To see both techniques in one program, read [plan-execute](src/styles/plan-execute.ts). It also calls `session.ask` once before the loop to get a plan.

### Write a compaction policy

Use a named function for the algorithm. In the [rolling summary example](examples/rolling-summary.ts), `summarizeOlder` keeps the original task and roughly 16,000 tokens of recent work. It replaces the intervening messages with a summary.

```ts
const rollingSummary = defineCompaction({
  name: "rolling-summary",
  when: windowUsed(0.8),
  rewrite: summarizeOlder,
});
```

`windowUsed(0.8)` fires strictly above 80% of the window. To reserve room for output, use `remainingTokensBelow(16_384)`. Both conditions supply the token threshold for the thrash check. A plain function like `when: (history) => history.length > 30` works for other rules.

Use the same policy with `session.remember` and `session.recover`. Recovery bypasses the condition on overflow. For a temporary projection, pass the policy to `session.view`. See [Write a custom compaction](website/i18n/en/docusaurus-plugin-content-docs/current/guides/write-compaction.md) for the full loop integration and summary options.

### Compaction contracts

`defineCompaction` checks two contracts whenever a compaction fires, including when it fails or finds no cut point and returns the messages unchanged:
- **no-shrink:** messages(after) ≥ messages(before).
- **thrash:** messages(after) + overhead ≥ trigger − δ, with δ = 5% of the window by default (`margin`).

Both checks use `messageTokens`, pi's per-message estimate, on both sides. `overhead` is what the last reply's provider usage adds on top of the messages: the system prompt, tool declarations, and the tokenizer's difference from the estimate. With it, the thrash check sees the size the next turn's trigger will measure. Comparing raw `tokens` would mix a usage-anchored "before" with an unanchored "after".

The thrash check applies only to compactions with a token `trigger`: pi, codex, claude-code, gemini-cli and truncate. Count-based ones, such as mask-observations, are checked for shrinking only.

A violation emits a `compaction-violation` event and changes nothing. Faithful styles keep their native behavior, so their violations are findings.

`bounded(r, { limit })` checks the result when `r` attempts compaction, throws a recoverable error, or handles overflow. A raw rewrite without `defineCompaction` also counts if it returns a different array. On an ordinary turn below the trigger, the policy stays idle.

If the result exceeds the limit, the default fallback rebuilds from the original input. It keeps the pinned task, a note, and as much recent history as fits. If the task, note and overhead alone exceed the estimate, the event reports `exceeded: true`. See [bounded](website/i18n/en/docusaurus-plugin-content-docs/current/guides/bounded.md) for the exact conditions.

`--bounded <limit>` wraps `session.remember` and `session.recover` through `run.remember`. It also wraps the `remember` step of `agent(spec)`. The `none` and `swe-agent` loops only use this fallback on overflow.

LLM summaries take an optional `maxTokens` (`summarize`, `askInContext`, and the codex, claude-code and gemini steps). The cap applies to the visible text. When the world reasons (a reasoning model and `--thinking` other than `off`), the request allows maxTokens + 32768 output tokens, clamped to the model's `maxTokens`, because reasoning and answer share `max_tokens` on OpenAI-compatible APIs. pi's own `compact()` uses its own limits.

### Optional shortcut: `agent(spec)`

When you do not need custom branches and only want the standard loop with coding-agent defaults (system prompt, `llm`, pi tool execution, stop when no tool calls, overflow recovery), `agent(spec)` is available as an optional shortcut:

```ts
import { agent, codexCompact } from "./src/dsl";

export default agent({ remember: codexCompact({ threshold: 0.9 }) });
```

- `init`, `view` and `remember` accept arrays, for example `view: [maskObservations({ keepLast: 8 }), showPlan(() => plan)]`.
- `agent(() => spec)` keeps per-run state in closures.
- Both `start`-based loops and `agent()` return a `Program = (task, run) => Promise<Result>` where `run` is `{ io, window?, tools?, remember?, signal? }`. `tools` overrides tool exposure (`--tools`), and `remember` wraps compaction (`--bounded`). Programs compose: a program can call another program with the same `run`.

### Tool exposure and code mode

`tools` (passed to `start(task, run, { tools })`, `agent({ tools })`, or overridden with `--tools`) decides how the world's tools reach the model. It is not a loop role. It sets which tools `llm` declares and which tool calls the program runs itself:

```ts
const session = start(task, run, { tools: codemode({ mode: "only" }) });
```

- **`direct`** (default): read/bash/edit/write are declared and called directly.
- **`codemode({ mode: "on" })`**: the direct tools plus `codemode`.
- **`codemode({ mode: "only" })`**: only `codemode` is declared. A direct call to a hidden tool fails with pi's "Tool X not found".

The model writes JavaScript that calls `await tools.<name>(args)` inside pi-codemode's QuickJS sandbox. Only the script's output becomes the tool result, so nested results never enter the context.

Every nested call is an ordinary `io.tool` call with id `<codemode id>/<n>`, so it burns fuel and is recorded. The whole script is one `io.script` step. A replay does not run the script again, because its timing, `Date.now()` and `Math.random()` could differ. It serves the recorded nested calls, burning the same fuel and emitting the same events, then the recorded result.

A script runs for at most 10 minutes; its `timeout_ms` option can only lower that. Running out of fuel stops the sandbox at once. A script returns only after every nested call it started has settled.

A codemode call is a normal toolCall/toolResult pair, so masking and cut points need no changes. The pi and claude-code compactions also find literal `path: "…"` arguments inside scripts; computed paths are not seen.

pi-coding-agent's own codemode tool is not exported. `steps/tools/codemode.ts` therefore uses pi-codemode's `CodemodeSandbox`, `renderToolSample` and `parseCodemodeSource`, and replicates pi's description, result formatting and system-prompt guideline (marked `pi:` in the source).

Differences from pi's codemode tool:
- No `store`, `image`, `models`, or tool search.
- Script output omits the "Wall time" line.
- Over-long output is not spilled to a temp file.

### Guard and replay

`--program` loads trusted TypeScript into the host process. The built-in loops route external calls through `run.io`. The guard cannot intercept direct host API calls or stop an arbitrary CPU loop.

- Each `llm`, `tool`, `readFile` and `script` call costs one unit of `--fuel`, including nested tool calls. `io.emit` is free.
- `--record` saves calls and results. `--replay` reuses the matching prefix and switches to live execution on divergence. Replaying a tool result skips the tool itself, so it does not recreate file changes on disk.

### Pi integration

- **Models and auth:** pi-ai's built-in catalog, plus an `openai-compatible` provider made with `createProvider` for a configured endpoint model.
- **Model calls:** `retryAssistantCall` handles retries, and `calculateCost` computes cost.
- **Tools:** `runToolCall` runs them, with the real assistant message and context.
- **Token estimates:** `estimateContextTokens`, anchored on the reported usage.
- **Compaction helpers:** `findCutPoint`, plus pi's own `compact()` for the pi style.
- **Transcript:** `SessionManager` writes it.

## Layout

```
src/dsl.ts      public DSL entrypoint (start, toolCalls, agent, rewrites, toolsets, types)
src/core/       types (IO, Ctx, Rewrite, Program, Event) and run guard (fuel, record/replay, events, tally)
src/session.ts  per-run model, tool, and history operations used by explicit loops
src/loop.ts     default loop used by agent(spec)
src/agent.ts    optional agent(spec) shortcut: defaults, arrays, closures
src/steps/      step building blocks, compaction/ (one file per Rewrite), tools/ (direct, codemode)
src/styles/     the 11 built-in styles
src/lib/        message helpers and the compaction vocabulary
src/pi.ts       the world: models, retries, tools, readFile
src/cli.ts      dslh
test/           offline tests against a scripted fake world
harbor/         Harbor adapter for FrontierHarness Eval (see harbor/README.md)
```

## Run

```sh
bun install
bun run typecheck && bun test
cp .env.example .env   # then set OPENAI_API_KEY and describe your endpoint's model
bun --env-file=.env src/cli.ts --style pi --model "$DSLH_MODEL" \
  --instruction task.md --cwd ./repo --window 16384 --log runs/pi
```

```
dslh --style <none|truncate|pi|codex|claude-code|swe-agent|swe-agent-bounded|gemini-cli|plan-execute|pi-codemode|swe-agent-codemode> | --program <file.ts>
     --instruction <file> --model <provider/id | endpoint model id> [--window <tokens>] [--fuel 3000]
     [--thinking off|…|max (default max)] [--tools direct|codemode-on|codemode-only (default: the style's)]
     [--bounded <limit>] [--log <dir>] [--cwd <dir>] [--timeout-ms N] [--record <file>] [--replay <file>]
     endpoint model: [--base-url URL] [--context-window N] [--max-tokens N] [--reasoning on|off]
                     [--thinking-levels LIST] [--price-input X] [--price-cached-input X] [--price-output X]
```

- **`--model`:** `provider/id` from pi's catalog uses that provider's usual API-key environment variable. Any other id is a model on an OpenAI-compatible endpoint (chat completions), such as OpenAI, vLLM or LiteLLM, with its key in `OPENAI_API_KEY`. The endpoint cannot describe the model, so its settings come from a flag or, failing that, an env var (see `.env.example`):

  | Flag | Env var | Meaning |
  |---|---|---|
  | `--base-url` | `OPENAI_BASE_URL` | endpoint URL (required) |
  | `--context-window` | `DSLH_MODEL_CONTEXT_WINDOW` | the model's real context window, in tokens (required) |
  | `--max-tokens` | `DSLH_MODEL_MAX_TOKENS` | maximum output tokens (required) |
  | `--reasoning` | `DSLH_MODEL_REASONING` | `on`: `--thinking` goes out as `reasoning_effort` (default `off`) |
  | `--thinking-levels` | `DSLH_MODEL_THINKING_LEVELS` | pi's `thinkingLevelMap`, e.g. `xhigh=xhigh,max=max` |
  | `--price-input`, `--price-cached-input`, `--price-output` | `DSLH_MODEL_PRICE_*` | USD per 1M tokens (default 0) |

  Without `--thinking-levels`, only OpenAI's levels go out (minimal to high); xhigh and max are sent as high. An endpoint that accepts more levels must say so.
- **`--window`:** the context window that compaction triggers measure against. It defaults to the model's context window.
- **Exit codes:** 0 when the agent finishes, 2 when it runs out of fuel, 130 when interrupted, and 1 on any other error.
- **`<log>/` contents:**
  - `events.jsonl`: one line per start, llm, tool, codemode, read, retry, compaction, compaction-violation, bounded-fallback or error event
  - `summary.json`: totals, including tokens, `peakContextTokens`, cost, compactions, view projections, `contracts`, and `codemode`. The `contracts` block holds violations by kind, bounded fallbacks, and the mean post-compaction size as a fraction of the window. The `codemode` block holds the counts of scripts and nested calls. It also holds `outputChars`, the text that entered the context, against `nestedResultChars`, the text that stayed in scripts.
  - `session/*.jsonl`: the pi session transcript

A `--program` file can default-export a `Program` directly (importing from `./src/dsl` when running from the repo root with `bun src/cli.ts`), or export `program(dsl)`, which receives the whole DSL so the compiled binary needs no imports:

```ts
export const program = (d: typeof import("./src/dsl")) =>
  d.agent({ view: d.maskObservations({ keepLast: 3 }), remember: d.truncate({ threshold: 0.7 }) });
```

(`program(d)` can equally return an explicit `async (task, run) => { ... }` loop using `d.start` and `d.toolCalls`.)

Build standalone binaries with `bun run build` (native) or `bun run build:linux` (`dist/dslh-linux-{x64,arm64}`). Code mode works in them because of two build details, following pi-codemode's "Bundled Node and Bun hosts":
- The QuickJS wasm is embedded with a `with { type: "file" }` import (`src/lib/sandbox.ts`).
- `src/codemode-worker.ts` is a second entrypoint, built with `--root .` so that its embedded path is `./src/codemode-worker.ts`.
