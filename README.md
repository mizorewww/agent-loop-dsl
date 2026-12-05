# agent-loop-dsl

A small TypeScript DSL for agent loops, built on [pi-sdk](https://github.com/earendil-works/pi). Context compaction is part of the loop. `dslh` is a single binary that runs one task with a chosen loop style (pi, Codex, Claude Code, SWE-agent, Gemini CLI, plan-execute, and codemode variants of pi and SWE-agent). It logs every model call, tool call and compaction.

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
- `mask` and `extractXmlTag` (plus `handoffMessage` from `src/lib/msg.ts`)

### Compaction contracts

`defineCompaction` checks two contracts whenever a compaction fires, including when it fails or finds no cut point and returns the messages unchanged:
- **no-shrink:** messages(after) ≥ messages(before).
- **thrash:** messages(after) + overhead ≥ trigger − δ, with δ = 5% of the window by default (`margin`).

Both checks use `messageTokens`, pi's per-message estimate, on both sides. `overhead` is what the last reply's provider usage adds on top of the messages: the system prompt, tool declarations, and the tokenizer's difference from the estimate. With it, the thrash check sees the size the next turn's trigger will measure. Comparing raw `tokens` would mix a usage-anchored "before" with an unanchored "after".

The thrash check applies only to compactions with a token `trigger`: pi, codex, claude-code, gemini-cli and truncate. Count-based ones, such as mask-observations, are checked for shrinking only.

A violation emits a `compaction-violation` event and changes nothing. Faithful styles keep their native behavior, so their violations are findings.

`bounded(r, { limit })` (`steps/compaction/bounded.ts`) is opt-in. When `r` compacts to more than `limit` (a fraction of the window, or tokens), it applies a deterministic fallback. "Compacts" means `r` changed the messages, a `defineCompaction` inside it fired, `r` threw, or the context overflowed. The fallback keeps the run's task (pinned even after an earlier summary replaced it), a note, and the newest messages that fit. If not even the newest turn fits, that turn is kept with its tool outputs cut to fit.

Proposition: if messages([task, note]) + overhead ≤ limit, then every compaction through `bounded(r)` yields messages(out) + overhead ≤ limit, for any `r`, including failing or throwing ones. Tokens are pi's estimate, and the bound covers only turns where `r` compacts. When messages([task, note]) + overhead > limit, the fallback event says `exceeded: true`. The fallback starts from `r`'s input, not its over-limit output, so it keeps the newest real turns. It runs only when a `defineCompaction` inside `r` fired, `r` threw, or the context overflowed. A raw `r` without any `defineCompaction` also triggers it by changing the messages. A non-compaction step in the same chain, such as plan-execute's error nudge, never does.

`--bounded <limit>` wraps any style's `remember` this way. A style with no `remember` step, such as swe-agent, is unaffected.

LLM summaries take an optional `maxTokens` (`summarize`, `askInContext`, and the codex, claude-code and gemini steps). The cap applies to the visible text. When the world reasons (a reasoning model and `--thinking` other than `off`), the request allows maxTokens + 32768 output tokens, clamped to the model's `maxTokens`, because reasoning and answer share `max_tokens` on OpenAI-compatible APIs. pi's own `compact()` uses its own limits.

`agent(spec)` has coding-agent defaults: a system prompt, `llm`, pi tool execution, and stop-when-no-tool-calls. So a style states only what differs from those defaults:

```ts
// src/styles/codex.ts
export default agent({ remember: codexCompact({ threshold: 0.9 }) });
```

- Roles take arrays, for example `view: [maskObservations({ keepLast: 8 }), showPlan(() => plan)]`.
- `agent(() => spec)` keeps per-run state in closures (see `styles/plan-execute.ts`).
- `agent()` returns a `Program = (task, { io, window?, tools?, remember?, signal? }) => Promise<Result>`. `tools` overrides the style's tool exposure (`--tools`), and `remember` wraps its remember step (`--bounded`). Programs compose: a program can call another program with the same `io`.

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

Every nested call is an ordinary `io.tool` call with id `<codemode id>/<n>`, so it burns fuel and is recorded. The whole script is one `io.script` step. A replay does not run the script again, because its timing, `Date.now()` and `Math.random()` could differ. It serves the recorded nested calls, burning the same fuel and emitting the same events, then the recorded result.

A script runs for at most 10 minutes; its `timeout_ms` option can only lower that. Running out of fuel stops the sandbox at once. A script returns only after every nested call it started has settled.

A codemode call is a normal toolCall/toolResult pair, so masking and cut points need no changes. The pi and claude-code compactions also find literal `path: "…"` arguments inside scripts; computed paths are not seen.

pi-coding-agent's own codemode tool is not exported. `steps/tools/codemode.ts` therefore uses pi-codemode's `CodemodeSandbox`, `renderToolSample` and `parseCodemodeSource`, and replicates pi's description, result formatting and system-prompt guideline (marked `pi:` in the source).

Differences from pi's codemode tool:
- No `store`, `image`, `models`, or tool search.
- There is no "Wall time" line, so results are deterministic.
- Over-long output is not spilled to a temp file.

Safety comes from capabilities:

- A program reaches the world only through `io`: `llm`, `tool`, `readFile`, and `script` (a codemode script around its nested `tool` calls).
- Every io call burns fuel, so every program terminates.
- Every io call is recorded and can be replayed. A replay serves recorded results until the program diverges.
- io calls emit typed `llm`/`tool`/`script`/`read` events, live and replayed alike, so a replay reports the same stats as the live run.

pi-sdk does the actual work, all of it in `src/pi.ts` and the steps:

- **Models and auth:** pi-ai's built-in catalog, plus an `openai-compatible` provider made with `createProvider` for a configured endpoint model.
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
cp .env.example .env   # then set OPENAI_API_KEY and describe your endpoint's model
bun --env-file=.env src/cli.ts --style pi --model "$DSLH_MODEL" \
  --instruction task.md --cwd ./repo --window 16384 --log runs/pi
```

```
dslh --style <pi|codex|claude-code|swe-agent|gemini-cli|plan-execute|pi-codemode|swe-agent-codemode> | --program <file.ts>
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

A `--program` file can export `program(dsl)`, which receives the whole DSL. That way the compiled binary needs no imports:

```ts
export const program = (d) => d.agent({ view: d.maskObservations({ keepLast: 3 }), remember: d.truncate({ threshold: 0.7 }) });
```

Build standalone binaries with `bun run build` (native) or `bun run build:linux` (`dist/dslh-linux-{x64,arm64}`). Code mode works in them because of two build details, following pi-codemode's "Bundled Node and Bun hosts":
- The QuickJS wasm is embedded with a `with { type: "file" }` import (`src/lib/sandbox.ts`).
- `src/codemode-worker.ts` is a second entrypoint, built with `--root .` so that its embedded path is `./src/codemode-worker.ts`.
