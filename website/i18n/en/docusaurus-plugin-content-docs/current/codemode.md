---
id: codemode
title: Code mode
sidebar_position: 4
---

Under default direct tool calling, an agent that reads several files or runs two commands issues structured tool calls across one or more turns. The full raw text returned by every tool call goes straight into the conversation history. If a test runner prints three thousand lines of logs and the model only needs two failing lines, all three thousand lines stay in context. "Code mode" (`src/steps/tools/codemode.ts` and `src/lib/sandbox.ts`) offers another option. The model writes a short JavaScript script that calls tools inside a sandbox, filters their outputs in variables, and returns only the final result to the conversation.

## Tool exposure: direct, codemode-on, and codemode-only

How world tools reach the model is configured through the `tools` field on `AgentSpec` (typed as `Toolset`). This setting stays independent of the five loop roles, so `src/loop.ts` needs no special cases. A `Toolset` has three parts: `declare` picks which tool schemas `llm` sends, `guidelines` appends prompt notes, and `local` maps program-implemented tools to handlers. On the CLI, `dslh --tools` can switch any built-in style to `direct`, `codemode-on`, or `codemode-only` without code edits.

Three toolset configurations are built in. Default `direct` (`src/steps/tools/direct.ts`) declares the four base tools directly and sends every call to `ctx.io.tool`. `codemode({ mode: "on" })` keeps all four direct tools and adds `codemode`, letting the model pick per turn between single calls and scripts. `codemode({ mode: "only" })`, used by `pi-codemode` and `swe-agent-codemode`, declares `codemode` alone. If the model calls an undeclared tool like `bash` directly, `runTools` returns `Tool bash not found` so all calls go through scripts.

```ts
import { agent, codemode, direct, piCompact } from "./dsl";

// Default mode: declare bash, read, edit, and write directly
export const directAgent = agent({ tools: direct, remember: piCompact() });

// Hybrid mode: keep the four direct tools and add codemode for batching or filtering
export const hybridAgent = agent({ tools: codemode({ mode: "on" }), remember: piCompact() });

// Script-only mode: declare codemode alone so tools are called inside scripts
export const scriptOnlyAgent = agent({ tools: codemode({ mode: "only" }), remember: piCompact() });
```

## QuickJS sandbox and nested IO accounting

When the model calls `codemode`, it passes raw JavaScript source without Markdown code fences. That source runs as an async function body supporting top-level `await` and `return`. The handler starts a QuickJS WebAssembly sandbox via `pi-codemode` (bytecode executed inside isolated linear memory). Each sandbox has a 256 MB heap limit, a 10-minute maximum timeout, and no Node.js APIs, filesystem, network sockets, or timers. A script reaches host tools only through `await tools.<name>(args)`, such as calling `tools.read` on a file path.

```js
// Example script passed to codemode: run tests and return only failing lines
const res = await tools.bash({ command: "bun test" });
const failing = res.output
  .split("\n")
  .filter((line) => line.includes("(fail)") || line.includes("error:"));
return { exitCode: res.exit_code, summary: failing.slice(0, 20).join("\n") };

// Only one formatted result enters messages (the full res.output log stays out):
// "Script completed\nOutput:\n{\"exitCode\":1,\"summary\":\"...\"}"
```

Even though the script runs inside WebAssembly, every nested tool call still passes through the host's `guard`. Inside `runScript`, the `n`-th nested call invokes `ctx.io.tool` with ID `<outer-id>/<n>` and `parent` set to the outer call ID. Calling `tools.read` ten times in a loop therefore deducts 10 units of fuel and emits ten nested `tool` events. If a nested call hits `OutOfFuel`, `runScript` closes the sandbox immediately to stop the VM. It then waits for all in-flight nested calls to finish and rethrows the error so script `try/catch` blocks cannot hide it.

The whole script executes inside one `ctx.io.script(call, run)` call. When recording, `guard` logs the outer `script` entry, appends each nested `tool` call in order, and stores the formatted output (capped at 10,000 tokens, with timing text omitted). On replay, when the `script` call and its nested entries match the log, `guard` skips running QuickJS. Instead, it replays the recorded nested `tool` events, deducts fuel as usual, and returns the saved script output.

Inside `Messages`, a `codemode` turn is stored as an ordinary `toolCall` and `toolResult` pair. Compaction steps such as `maskObservations` and `splitByTokens` therefore work on code-mode histories unchanged. For file-tracking lists in `pi` and `claude-code`, `fileOps` in `src/lib/msg.ts` scans scripts for literal paths like `tools.read({ path: "a.py" })`. Paths built dynamically in variables cannot be extracted statically.

## Empirical finding: scripts ran cleanly, without context savings under default prompts

Code mode is often expected to filter long command logs inside JavaScript so less text enters the context window. To test whether models do that, `tally()` in `src/core/run.ts` tracks two character counts. `nestedResultChars` sums the raw text returned to scripts by nested `tools.*` calls, while `outputChars` sums the formatted script output that entered `Messages`. `summary.json` reports their ratio `outputToNestedRatio`: values well below `1.0` indicate filtering, while values near `1.0` indicate pass-through output.

In two end-to-end tests with `deepseek-v4.1-flash:1017` (`thinking: max`), the sandbox, nested fuel tracking, and Linux binaries worked cleanly and solved both tasks. However, `outputToNestedRatio` stayed near `1.0` in both runs. A local `pi-codemode` run executed 10 scripts and 11 nested calls, producing `10,025` `nestedResultChars` and `10,317` `outputChars` (ratio `1.0291`). The Harbor container test on `regex-log` ran 13 scripts and 20 nested calls, producing `5,632` `nestedResultChars` and `5,659` `outputChars` (ratio `1.0048`).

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

Inspecting the recorded scripts explains why: on nearly every turn, the model called `await tools.bash(...)` and passed `out.output` straight to `console.log`. Adding the `Script completed` header made `outputChars` slightly larger than the raw nested outputs. Providing a JavaScript sandbox enables output filtering, yet under default prompts this model still printed full outputs back into context. Future runs can track `outputToNestedRatio` and `peakContextTokens` to test whether explicit filtering prompts or multi-call batching change that habit.
