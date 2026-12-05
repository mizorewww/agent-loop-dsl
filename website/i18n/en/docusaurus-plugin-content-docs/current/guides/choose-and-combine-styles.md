---
id: choose-and-combine-styles
slug: /guides/choose-and-combine-styles
title: Choose and Combine Styles
description: Pick a built-in harness style, tune step parameters, and combine view and remember steps in TypeScript.
---

A **style** is a `Program` built with `agent(spec)`. You can run any of the nine built-in styles from the CLI, tune its step options, or chain multiple steps across `view` and `remember`:

```ts title="hybrid-style.ts"
import { agent, codexCompact, maskObservations, reflectOnErrors } from "./src/dsl";

export default agent({
  view: maskObservations({ keepLast: 6 }),
  remember: [
    codexCompact({ threshold: 0.85, maxTokens: 4_000 }),
    reflectOnErrors(3),
  ],
});
```

## Pick a Built-in Style

Pass `--style <name>` to `dslh` to run one of the built-in styles without writing any TypeScript:

```bash
dslh --style codex --instruction task.md --cwd ./repo --window 65536 --log runs/codex
```

Choose a starting style based on how you want history managed:

- **`pi`**: Incremental summary near the window limit while keeping the newest ~20K tokens intact. Good general default.
- **`swe-agent` / `swe-agent-bounded`**: Masks tool outputs older than the last 5 turns in `view` without deleting anything from history (`swe-agent-bounded` also caps each `view` projection at `0.9 * window` via `bounded()`).
- **`codex`**: Replaces history past 90% of the window with preserved user messages plus a handoff summary.
- **`claude-code`**: Summarizes into 9 sections near the window limit and re-reads up to 5 recently touched files from disk via `io.readFile`.
- **`gemini-cli`**: Compresses the oldest 70% into a self-verified `<state_snapshot>` XML block once history passes 50% of the window.
- **`plan-execute`**: Drafts a numbered plan before turn 1, pins it in `view`, masks older outputs, compacts with `piCompact`, and nudges after 3 consecutive tool errors.
- **`pi-codemode` / `swe-agent-codemode`**: Pairs `pi` or `swe-agent` with `codemode({ mode: "only" })` so the model calls tools from JavaScript inside QuickJS.

See [Built-in Styles](../styles) for the full comparison table and source definitions.

## Tune Step Options

Every built-in style is a one-line call to a step factory. Create a `.ts` file to override thresholds, token budgets, or summary caps:

```ts title="tuned-claude.ts"
import { agent, claudeCodeCompact } from "./src/dsl";

export default agent({
  window: 65_536,
  remember: claudeCodeCompact({
    maxFiles: 3,
    fileChars: 12_000,
    maxTokens: 3_000,
  }),
});
```

Note that `--window` and `--tools` on the `dslh` command line override `window` and `tools` in `AgentSpec`.

## Combine `view` and `remember` Steps

`init`, `view`, and `remember` each accept either a single `Rewrite` or an array `Rewrite[]`. Arrays execute left to right, passing each step's output as the next step's input:

```ts title="layered-style.ts"
import {
  agent, bounded, maskObservations, piCompact, plan, reflectOnErrors, showPlan,
} from "./src/dsl";

export default agent(() => {
  let currentPlan = "";
  return {
    init: plan((p) => { currentPlan = p; }),
    view: [
      maskObservations({ keepLast: 8 }),
      showPlan(() => currentPlan),
    ],
    remember: [
      bounded(piCompact({ reserve: 12_000, keepRecent: 16_000 }), { limit: 0.75 }),
      reflectOnErrors(3),
    ],
  };
});
```

In this configuration:

1. `init` asks the model for a short plan once before turn 1.
2. On every turn, `view` hides older tool outputs and prepends the plan for that model call only, leaving the stored transcript unchanged.
3. After each non-final turn, `remember` runs `piCompact` wrapped in `bounded()`, then appends a reflection prompt if the last 3 tool results were errors.

## Run Your Style File with `--program`

`dslh --program <file.ts>` supports two export conventions:

1. **Default export** (when importing from a local checkout of the repository):

   ```ts title="from-repo.ts"
   import { agent, truncate } from "./src/dsl";
   export default agent({ remember: truncate({ threshold: 0.8, target: 0.5 }) });
   ```

2. **`program(dsl)` factory** (works anywhere on disk with a compiled `dist/dslh` binary, since `dslh` injects the DSL module at runtime):

   ```ts title="/tmp/standalone-style.ts"
   export const program = (d: typeof import("./src/dsl")) =>
     d.agent({
       view: d.maskObservations({ keepLast: 4 }),
       remember: d.codexCompact({ threshold: 0.85 }),
     });
   ```

Run either file with:

```bash
dslh --program /tmp/standalone-style.ts --instruction task.md --cwd ./repo
```
