---
id: codemode
slug: /codemode
title: Use Code Mode
description: Let the model batch, chain, and filter tool calls inside a QuickJS sandbox.
---

To enable code mode directly in a `Program`, launch it with `start(task, run, { tools: codemode({ mode: "only" }) })`. The `Program` body stays unchanged, and tools are exposed only through the code interface.

In **code mode**, the model can combine several tool calls in a JavaScript snippet executed inside a QuickJS WebAssembly sandbox (`@earendil-works/pi-codemode`). Only what the script prints or returns enters the conversation history:

```ts title="codemode-agent.ts"
import { agent, codemode, piCompact } from "./src/dsl";

export default agent({
  tools: codemode({ mode: "only" }),
  remember: piCompact(),
});
```

Enable code mode on any built-in style from the CLI with `--tools`, or use the built-in `pi-codemode` and `swe-agent-codemode` styles:

```bash
dslh --style pi --tools codemode-only --model glm-5.3-flash --instruction task.md --cwd ./repo --log runs/cm
```

## Choose `"only"` vs `"on"`

`codemode({ mode })` offers two tool-exposure modes:

- **`mode: "only"`** (default for `codemode()`, CLI `--tools codemode-only`): Only the `codemode` tool is declared to the model. All calls to `bash`, `read`, `edit`, and `write` happen inside scripts via `await tools.<name>(...)`. Direct calls to `bash` or `read` are rejected as unknown tools.
- **`mode: "on"`** (CLI `--tools codemode-on`): The four standard coding tools remain directly callable, and `codemode` is offered alongside them for batching or filtering large outputs.

## What Scripts Can Do in the Sandbox

The model passes raw JavaScript (no Markdown fences) in the `code` argument of `codemode`. The snippet runs as an `async` function body in QuickJS (256 MB memory limit, no Node APIs, no direct filesystem, no network, no timers):

```js
// @options: {"max_output_tokens": 4000, "timeout_ms": 60000}
const files = ["src/agent.ts", "src/loop.ts", "src/cli.ts"];
const reads = await Promise.all(
  files.map(async (path) => ({ path, body: await tools.read({ path }) })),
);

for (const { path, body } of reads) {
  const exports = body.split("\n").filter((line) => line.startsWith("export "));
  text(`${path}:\n${exports.join("\n")}`);
}

const testRun = await tools.bash({ command: "bun test" });
if (testRun.exit_code !== 0) {
  return `Tests failed (exit ${testRun.exit_code}):\n${testRun.output.slice(-1500)}`;
}
return "All tests passed.";
```

Sandbox globals and rules:

- **`await tools.<name>(args)`**: Invokes a host tool through `ctx.io.tool`. Tools without an `outputSchema` (`read`, `edit`, `write`) resolve to a string and throw an `Error` on failure. Tools with an `outputSchema` (`bash`, which returns `{ output, exit_code, ... }`) resolve with that structured object even when `exit_code !== 0`, so scripts should inspect `exit_code`.
- **`text(value)` / `console.log(...)` / `return`**: Emit output back to the model. Multiple `text()` items are separated by `==> text N/M <==` headers, and `console.log` lines are grouped into a trailing `<console_output>` block.
- **`exit()`**: Ends script execution immediately. Any nested tool calls still in flight when a script finishes are cancelled, and the sandbox waits for them to settle before returning.
- **`ALL_TOOLS`**: Array of `{ name, description }` listing every callable tool.
- **`// @options: {...}`**: Optional first-line JSON comment configuring `max_output_tokens` (default `10_000`, estimated at 4 chars/token; excess output is head+tail truncated) and `timeout_ms` (default and hard cap `600_000` ms, or 10 minutes).

## Fuel, Replay, and `summary.json` Metrics

Code mode preserves the exact same `io` guarantees as direct tool calls:

- Starting a script burns 1 fuel unit (`io.script`), and each `await tools.<name>(...)` call inside it burns 1 fuel unit (`io.tool` with ID `<callId>/<n>`). If fuel runs out mid-script, the QuickJS VM closes immediately so `try/catch` inside user JS cannot swallow `OutOfFuel`.
- `fileOps()` extracts literal `path` strings inside `tools.read/edit/write({ path: "..." })` calls in scripts, so `piCompact` and `claudeCodeCompact` still track read and modified files. (Computed dynamic paths are not statically extracted.)
- On `--replay`, a matching finished script is not re-executed in QuickJS; `guard()` replays its recorded nested `tool` events and exact script output.

In `summary.json`, inspect the `codemode` block to see whether scripts actually filtered output before returning it to the model:

```json title="summary.json (codemode section)"
"codemode": {
  "scripts": 6,
  "scriptErrors": 0,
  "nestedCalls": 19,
  "outputChars": 8420,
  "nestedResultChars": 41200,
  "outputToNestedRatio": 0.2044
}
```

`outputToNestedRatio` compares characters entering the model context (`outputChars`) against raw characters returned by nested tools (`nestedResultChars`). Note that models do not filter automatically: in initial smoke runs, `deepseek-v4.1-flash` printed nested outputs nearly verbatim (`outputToNestedRatio` near `1.0`); see [Experiments](./running-and-experiments).
