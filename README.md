# agent-loop-dsl

A small TypeScript DSL for agent loops, built on [pi-sdk](https://github.com/earendil-works/pi). Context compaction is part of the loop. `dslh` is a single binary that runs one task with a chosen loop style (pi, Codex, Claude Code, SWE-agent, Gemini CLI, OpenHands, plan-execute). It logs every model call, tool call and compaction.

## Idea

An agent is a loop over five roles. Data moves between them explicitly:

```ts
for (let turn = 1; ; turn++) {
  const context = await view(messages, ctx);       // what the model sees this turn
  const reply   = await think(context, ctx);       // AssistantMessage
  const results = await act(reply, ctx);           // ToolResultMessage[]
  messages = [...messages, reply, ...results];     // the loop commits the turn itself
  if (stop({ reply, results, messages, turn })) return { messages, turns: turn, reason: "completed" };
  messages = await remember(messages, ctx);        // never runs on the final turn
}
```

That is `src/loop.ts`, plus one branch: a context overflow makes the loop compact instead of retrying.

The core abstraction is a compaction, and it has a single type:

```ts
type Rewrite = (msgs: AgentMessage[], ctx: Ctx) => AgentMessage[] | Promise<AgentMessage[]>;
```

Where you place a Rewrite decides what it does:

- **In `view`** it is a projection. The model sees the rewritten messages, but the transcript stays as it was. SWE-agent's observation masking works this way.
- **In `remember`** it is destructive: `history_t = f(history_{t-1})`. The pi, Codex and Claude Code summaries work this way.

The same Rewrite can go in either place. To create one, call `defineCompaction({ name, when, rewrite })`. The steps are written with a small vocabulary from `src/lib/compaction.ts`:

- `tokens` and `overWindow`
- `splitByTokens` and `keepLastTokens`
- `summarize` (out of band) and `askInContext` (in context, with tools declared but `toolChoice: "none"`)
- `mask`, `handoffMessage` and `extractXmlTag`

`agent(spec)` has coding-agent defaults: a system prompt, `llm`, pi tool execution, and stop-when-no-tool-calls. So a style states only what differs from those defaults:

```ts
// src/styles/codex.ts
export default agent({ remember: codexCompact({ threshold: 0.9 }) });
```

- Roles take arrays, for example `view: [maskObservations({ keepLast: 8 }), showPlan(() => plan)]`.
- `agent(() => spec)` keeps per-run state in closures (see `styles/plan-execute.ts`).
- `agent()` returns a `Program = (task, { io, window, signal }) => Promise<Result>`. Programs compose: a program can call another program with the same `io`.

### Tool exposure and code mode

`tools` on the spec decides how the world's tools reach the model. It is not a loop role. It sets which tools `llm` declares and which tool calls the program runs itself:

```ts
// src/styles/pi-codemode.ts
export default agent({ tools: codemode({ mode: "only" }), remember: piCompact() });
```

- **`direct`** (default): read/bash/edit/write are declared and called directly.
- **`codemode({ mode: "on" })`**: the direct tools plus `codemode`.
- **`codemode({ mode: "only" })`**: only `codemode` is declared. A direct call to a hidden tool fails with pi's "Tool X not found".

The model writes JavaScript that calls `await tools.<name>(args)` inside pi-codemode's QuickJS sandbox. Only the script's output becomes the tool result, so nested results never enter the context.

Every nested call is an ordinary `io.tool` call with id `<codemode id>/<n>`, so it burns fuel and is recorded. The whole script is one `io.script` step, and a replay returns the recorded result.

A codemode call is a normal toolCall/toolResult pair, so masking and cut points need no changes. The pi and claude-code compactions also find literal `path: "…"` arguments inside scripts; computed paths are not seen.

pi-coding-agent's own codemode tool is not exported. `steps/tools/codemode.ts` therefore uses pi-codemode's `CodemodeSandbox`, `renderToolSample` and `parseCodemodeSource`, and replicates pi's description, result formatting and system-prompt guideline (marked `pi:` in the source).

Differences from pi's codemode tool:
- No `store`, `image`, `models`, or tool search.
- There is no "Wall time" line, so results are deterministic.
- Over-long output is not spilled to a temp file.

Safety comes from capabilities:

- A program reaches the world only through `io`: `llm`, `tool` and `readFile`.
- Every io call burns fuel, so every program terminates.
- Every io call is recorded and can be replayed. A replay serves recorded results until the program diverges.
- io calls emit typed `llm`/`tool`/`script`/`read` events, live and replayed alike, so a replay reports the same stats as the live run.

pi-sdk does the actual work, all of it in `src/pi.ts` and the steps:

- **Models and auth:** pi-ai's built-in catalog, plus an `ollama` provider made with `createProvider`.
- **Model calls:** `retryAssistantCall` handles retries, and `calculateCost` computes cost.
- **Tools:** `runToolCall` runs them, with the real assistant message and context.
- **Token estimates:** `estimateContextTokens`, anchored on the reported usage.
- **Compaction helpers:** `findCutPoint`, plus pi's own `compact()` for the pi style.
- **Transcript:** `SessionManager` writes it.

## Layout

```
src/core/       types (IO, Ctx, Rewrite, Program, Event) and run (fuel, record/replay, events, tally)
src/loop.ts     the loop, nothing else
src/agent.ts    agent(spec): defaults, arrays, closures
src/steps/      one file per step: init/ view/ think/ act/ stop/ remember/, compaction/ (one file per Rewrite), tools/ (direct, codemode)
src/styles/     one file per style, each a one-line config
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
# .env: OLLAMA_API_KEY=...  OLLAMA_BASE_URL=https://ollama.com/v1
bun --env-file=.env src/cli.ts --style pi --model deepseek-v4.1-flash:1017 \
  --instruction task.md --cwd ./repo --window 16384 --log runs/pi
```

```
dslh --style <pi|codex|claude-code|swe-agent|gemini-cli|openhands|plan-execute|pi-codemode|swe-agent-codemode> | --program <file.ts>
     --instruction <file> [--model glm-5.3-flash | provider/id] [--window 131072] [--fuel 3000]
     [--thinking off|…|max (default max)] [--tools direct|codemode-on|codemode-only (default: the style's)]
     [--log <dir>] [--cwd <dir>] [--base-url URL] [--timeout-ms N] [--record <file>] [--replay <file>]
```

- **`--model`:** a bare id is an Ollama model on the OpenAI-compatible endpoint. `provider/id` selects a model from pi's catalog, using that provider's usual API-key environment variable.
- **`--window`:** the context window that compaction triggers measure against.
- **Exit codes:** 0 when the agent finishes, 2 when it runs out of fuel, 130 when interrupted, and 1 on any other error.
- **`<log>/` contents:**
  - `events.jsonl`: one line per llm, tool, read, retry or compaction event
  - `summary.json`: totals, including tokens, `peakContextTokens`, cost, compactions, view projections, and `codemode`. The `codemode` block holds the counts of scripts and nested calls. It also holds `outputChars`, the text that entered the context, against `nestedResultChars`, the text that stayed in scripts.
  - `session/*.jsonl`: the pi session transcript

A `--program` file can export `program(dsl)`, which receives the whole DSL. That way the compiled binary needs no imports:

```ts
export const program = (d) => d.agent({ view: d.maskObservations({ keepLast: 3 }), remember: d.truncate({ threshold: 0.7 }) });
```

Build standalone binaries with `bun run build` (native) or `bun run build:linux` (`dist/dslh-linux-{x64,arm64}`). Code mode works in them because of two build details, following pi-codemode's "Bundled Node and Bun hosts":
- The QuickJS wasm is embedded with a `with { type: "file" }` import (`src/lib/sandbox.ts`).
- `src/codemode-worker.ts` is a second entrypoint, built with `--root .` so that its embedded path is `./src/codemode-worker.ts`.
