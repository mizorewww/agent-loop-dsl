---
id: codemode
title: Code mode
sidebar_position: 4
---

Under standard direct tool calling, an agent that wants to inspect several files or run two commands issues structured tool calls across one or more turns, and the complete raw text of every tool output enters the conversation history. If a test command prints three thousand lines of logs and the model only cares about two failing assertions at the bottom, all three thousand lines still sit in the transcript and burn context budget. "Code mode" (implemented in `src/steps/tools/codemode.ts` and `src/lib/sandbox.ts`) changes how tools are exposed: the model writes a short JavaScript script that calls tools inside a sandbox, inspects their return values in variables, and returns only the final output to the conversation.

## Tool exposure: direct, codemode-on, and codemode-only

How world tools reach the model is configured through the `tools` property on `AgentSpec` (typed as `Toolset`), which stays separate from the five loop roles so `src/loop.ts` needs no special cases. A `Toolset` defines three things: `declare(world)` chooses which tool schemas `llm` passes to the model, `guidelines` appends usage notes to the system prompt, and `local` maps tool names implemented inside the program (like `codemode`) to their handler functions. On the command line, `dslh --tools direct|codemode-on|codemode-only` overrides this setting for any built-in style without editing source files.

Three toolset configurations ship out of the box. The default `direct` (`src/steps/tools/direct.ts`) declares `bash`, `read`, `edit`, and `write` directly and sends every call straight to `ctx.io.tool`. `codemode({ mode: "on" })` (CLI `--tools codemode-on`) keeps all four direct tools declared and adds the `codemode` tool alongside them, letting the model pick between direct calls and scripts per turn. `codemode({ mode: "only" })` (CLI `--tools codemode-only`, used by `pi-codemode` and `swe-agent-codemode`) declares `codemode` alone; if the model tries to call a hidden tool such as `bash` directly, `runTools` rejects it with `Tool bash not found` so the model routes all work through scripts.

```ts
import { agent, codemode, direct, piCompact } from "./dsl";

// Default: declare bash, read, edit, and write directly
export const directAgent = agent({ tools: direct, remember: piCompact() });

// Hybrid: offer the four direct tools plus codemode for batching or filtering
export const hybridAgent = agent({ tools: codemode({ mode: "on" }), remember: piCompact() });

// Script-only: hide direct tools so every call runs inside a codemode script
export const scriptOnlyAgent = agent({ tools: codemode({ mode: "only" }), remember: piCompact() });
```

## QuickJS sandbox and nested IO accounting

When the model calls `codemode`, it passes raw JavaScript source (no Markdown fences) that runs as an async function body supporting top-level `await` and `return`. The handler spins up an isolated QuickJS WebAssembly sandbox from `@earendil-works/pi-codemode` (WebAssembly is a portable bytecode format executed inside an isolated linear memory) with a 256 MB heap cap, a 10-minute default timeout, and zero access to Node APIs, the host filesystem, network sockets, or timers. The script's only bridge to the outside world is `await tools.<name>(args)`, such as `await tools.read({ path: "src/loop.ts" })` or `await tools.bash({ command: "bun test" })`.

```js
// Example script passed to codemode: run tests and return only failing lines
const res = await tools.bash({ command: "bun test" });
const failing = res.output
  .split("\n")
  .filter((line) => line.includes("(fail)") || line.includes("error:"));
return { exitCode: res.exit_code, summary: failing.slice(0, 20).join("\n") };
```

Even though the JavaScript runs inside WebAssembly, every nested tool call inside the script still passes through the host's `guard`. In `runScript` (`src/steps/tools/codemode.ts`), the `n`-th call to `tools.<name>` invokes `ctx.io.tool` with a synthetic call ID `<codemode-call-id>/<n>` and `parent: call.id`. Ten `tools.read` calls inside one loop therefore burn ten units of fuel and emit ten nested `tool` events, preventing scripts from sidestepping host budgets; if `OutOfFuel` is thrown on a nested call, `runScript` saves the fatal error and rethrows it after closing the sandbox so a script `try/catch` block cannot swallow it.

Around those nested calls, the entire script runs inside one `ctx.io.script(call, run)` step. During recording, `guard` logs the outer `script` entry, logs each nested `tool` call in execution order, and stores the formatted script result (capped at `10,000` tokens by default, with wall-clock timing lines omitted so outputs stay deterministic). During replay, when a `script` call matches the log, `guard` skips re-running the sandbox code (whose `Date.now()` or `Math.random()` could differ), replays the recorded nested tool events and fuel deductions in order, and returns the recorded `script` result directly. Because a `codemode` turn appears in `Messages` as an ordinary `toolCall` and `toolResult` pair, `maskObservations` and `findCutPoint` work unchanged, while `fileOps` in `src/lib/msg.ts` scans scripts for literal paths like `tools.read({ path: "a.py" })` (computed paths cannot be extracted statically).

## Measured finding: scripts ran cleanly, with no context savings yet

One natural hope for code mode is that scripts will filter bulky command outputs inside JavaScript so far less text enters the conversation window. To measure whether models actually do that, `tally()` in `src/core/run.ts` tracks two character totals across a run: `nestedResultChars` (the raw text returned to scripts by nested `tools.*` calls) and `outputChars` (the formatted script output that entered the conversation history), reporting their ratio as `outputToNestedRatio = outputChars / nestedResultChars` in `summary.json`. A ratio well below `1.0` means scripts compressed tool outputs before returning; a ratio near `1.0` means scripts echoed almost everything back.

In initial end-to-end runs with `deepseek-v4.1-flash:1017` (`thinking: max`), the QuickJS sandbox, nested `io.tool` accounting, and standalone Linux binary builds all worked cleanly and solved the tasks, while `outputToNestedRatio` landed right around `1.0`. On a local end-to-end coding task under `pi-codemode`, the model ran 10 scripts making 11 nested tool calls, producing `10,025` `nestedResultChars` and `10,317` `outputChars` (`outputToNestedRatio = 1.0291`). On the Harbor smoke test for `terminal-bench/regex-log` (reward `1.0`), it ran 13 scripts making 20 nested calls, producing `5,632` `nestedResultChars` and `5,659` `outputChars` (`outputToNestedRatio = 1.0048`).

```json
{
  "style": "pi-codemode",
  "model": "deepseek-v4.1-flash:1017",
  "thinking": "max",
  "exit": "completed",
  "turns": 14,
  "codemode": {
    "scripts": 13,
    "scriptErrors": 0,
    "nestedCalls": 20,
    "outputChars": 5659,
    "nestedResultChars": 5632,
    "outputToNestedRatio": 1.0048
  }
}
```

Inspecting the recorded scripts explains the `1.0` ratio right away: on nearly every turn, `deepseek-v4.1-flash:1017` wrote pass-through code that awaited `tools.bash(...)` and passed `out.output` straight to `console.log`, echoing full nested outputs under the `Script completed` header. Giving a model a JavaScript sandbox provides the mechanism to filter tool outputs, yet with standard guidelines this model defaulted to echoing raw results into its own context anyway. Future runs can use `outputToNestedRatio` and `peakContextTokens` to test whether stronger filtering prompts or multi-call batching change that behavior on longer tasks.
