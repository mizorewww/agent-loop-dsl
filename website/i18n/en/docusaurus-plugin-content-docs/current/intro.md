---
id: intro
slug: /intro
title: Introduction
description: Express, compose, and evaluate coding-agent loops and context compaction in TypeScript.
---

`agent-loop-dsl` is a TypeScript toolkit built on [`pi-sdk`](https://github.com/earendil-works/pi) for expressing coding-agent loops and context compaction strategies as small, composable functions.

A coding-agent harness (such as Pi, Codex, Claude Code, Gemini CLI, or SWE-agent) takes only a few lines to express as a **style**:

```ts title="my-style.ts"
import { agent, codexCompact, maskObservations } from "./src/dsl";

export default agent({
  view: maskObservations({ keepLast: 5 }),
  remember: codexCompact({ threshold: 0.9 }),
});
```

Run any built-in style or custom TypeScript file from the command line with `dslh`:

```bash
dslh --program my-style.ts --instruction task.md --cwd ./repo --log runs/demo
```

## Why `agent-loop-dsl` Exists

- **Controlled harness comparisons**: Every style shares the same model client, system prompt, and four coding tools (`bash`, `read`, `edit`, `write`), isolating the effect of loop structure and context compaction.
- **Composable loop primitives**: Compactions, stop rules, tool modes (`direct` or `codemode`), and sub-agent loops are plain TypeScript functions that chain and nest without framework ceremony.
- **Guarded, replayable execution**: Programs touch the outside world exclusively through a host-controlled `io` capability, giving every run fuel limits, structured telemetry (`events.jsonl`, `summary.json`), and deterministic offline replay.

## Where to Next

- **[Quickstart](./quickstart)**: Install dependencies, configure an API key, run `dslh --style pi` on a local task, and inspect the generated logs.
- **[Foundations](./foundations)**: Review how coding-agent loops, context windows, and compaction work if you are new to agents.
- **[Write Your Own Compaction](./guides/write-compaction)**: Build a custom compaction step with `defineCompaction`, token triggers, and runtime contracts.
- **[Change the Loop](./changing-the-loop)**: Replace individual loop roles (`think`, `stop`) or write a multi-stage `Program` that delegates to sub-agents.
- **[Built-in Styles](./styles)**: Compare the nine built-in harness styles (`pi`, `codex`, `claude-code`, `swe-agent`, `swe-agent-bounded`, `gemini-cli`, `plan-execute`, `pi-codemode`, `swe-agent-codemode`).
- **[Reference](./reference/agent-and-core)**: Look up `agent()` options, step parameters, `dslh` CLI flags, and log schemas.
