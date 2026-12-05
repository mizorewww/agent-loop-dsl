---
id: quickstart
slug: /quickstart
title: Quickstart
description: Run your first coding-agent style with dslh and inspect its event and summary logs.
---

In this tutorial, you will install `agent-loop-dsl`, run the built-in `pi` style on a tiny local bug-fix task, inspect the event and summary logs, and run a custom TypeScript style file.

If you are new to agent loops or context compaction, you can optionally read [Foundations](./foundations) first.

## Prerequisites

- [Bun](https://bun.sh) 1.3+ installed on your machine.
- An API key for any OpenAI-compatible (chat completions) endpoint, or for any provider in `pi-ai`'s catalog (such as Anthropic, OpenAI, or Google).

## Install and Build

Clone the repository and install dependencies with Bun:

```bash
git clone https://github.com/mizorewww/agent-loop-dsl.git
cd agent-loop-dsl
bun install
```

You can run the CLI directly from source with `bun src/cli.ts`, or compile a standalone `./dist/dslh` binary:

```bash
bun run build
```

## Configure Your API Key

`--model` is required. A model ID that is not in `pi-ai`'s built-in catalog (such as `glm-5.3-flash`) is a model on an OpenAI-compatible endpoint. The endpoint URL comes from `OPENAI_BASE_URL`, which is required and has no default. The key comes from `OPENAI_API_KEY`. The endpoint cannot tell `dslh` the model's context window or maximum output tokens, so you must set both. Reasoning, extra thinking levels and prices are optional. The full list is in the [CLI reference](./reference/cli-and-logs) and in `.env.example` at the repository root. Export them in the shell, or copy `.env.example` to `.env` and fill it in:

```bash
export OPENAI_BASE_URL="https://api.example.com/v1"
export OPENAI_API_KEY="your-api-key"
export DSLH_MODEL_CONTEXT_WINDOW=131072
export DSLH_MODEL_MAX_TOKENS=32768
export DSLH_MODEL_REASONING=on
```

To use a provider from `pi-ai`'s built-in catalog instead, pass `provider/id` to `--model` and set that provider's standard environment variable (for example, `ANTHROPIC_API_KEY` with `--model anthropic/claude-sonnet-4-5`, or `OPENAI_API_KEY` with `--model openai/gpt-4.1`).

## Run a Style on a Tiny Task

Create a small workspace with a deliberate bug in `math.js` and an instruction file:

```bash
mkdir -p /tmp/demo-repo
printf 'export const add = (a, b) => a - b;\n' > /tmp/demo-repo/math.js
printf 'Fix the bug in math.js so add(2, 3) returns 5. Verify with bun -e.\n' > /tmp/demo-task.md
```

Run `./dist/dslh` (or `bun src/cli.ts`) with `--style pi`:

```bash
./dist/dslh \
  --style pi \
  --model glm-5.3-flash \
  --instruction /tmp/demo-task.md \
  --cwd /tmp/demo-repo \
  --log /tmp/demo-log
```

`dslh` prints one progress line per event to `stderr`:

```text
[dslh] start pi openai-compatible/glm-5.3-flash window=131072 thinking=max
[dslh] llm in=869 out=33 calls=1 5285ms
[dslh] tool bash 17ms
[dslh] llm in=229 out=103 calls=1 1042ms
[dslh] tool edit 2ms
[dslh] llm in=219 out=75 calls=1 1032ms
[dslh] tool bash 19ms
[dslh] llm in=197 out=79 calls=0 732ms
[dslh] exit=completed turns=4 llm=4 tools=3 compactions=0 violations=0/0(no-shrink/thrash)
```

When the model replies with zero tool calls (`calls=0`), the default `noToolCalls` stop condition ends the loop with `exit=completed` and exit code `0`.

## Read `events.jsonl` and `summary.json`

Passing `--log /tmp/demo-log` writes three artifacts:

- `events.jsonl`: one JSON line per event (`start`, `llm`, `tool`, `codemode`, `read`, `retry`, `compaction`, `compaction-violation`, `bounded-fallback`, `error`), stamped with elapsed milliseconds `t`.
- `summary.json`: run-level totals written when the process exits.
- `session/*.jsonl`: full message transcript and compaction snapshots in `pi` session format.

Inspect `events.jsonl`:

```json title="/tmp/demo-log/events.jsonl"
{"t":2,"event":"start","style":"pi","tools":null,"bounded":null,"model":"openai-compatible/glm-5.3-flash","window":131072,"fuel":3000,"thinking":"max","cwd":"/tmp/demo-repo"}
{"t":5292,"event":"llm","model":"glm-5.3-flash","ms":5285,"stop":"toolUse","in":869,"out":33,"cacheRead":0,"cacheWrite":0,"cost":0,"calls":1,"replayed":false}
{"t":5311,"event":"tool","name":"bash","ms":17,"error":false,"replayed":false}
{"t":6353,"event":"llm","model":"glm-5.3-flash","ms":1042,"stop":"toolUse","in":229,"out":103,"cacheRead":768,"cacheWrite":0,"cost":0,"calls":1,"replayed":false}
{"t":6355,"event":"tool","name":"edit","ms":2,"error":false,"replayed":false}
{"t":7388,"event":"llm","model":"glm-5.3-flash","ms":1032,"stop":"toolUse","in":219,"out":75,"cacheRead":896,"cacheWrite":0,"cost":0,"calls":1,"replayed":false}
{"t":7407,"event":"tool","name":"bash","ms":19,"error":false,"replayed":false}
{"t":8143,"event":"llm","model":"glm-5.3-flash","ms":732,"stop":"stop","in":197,"out":79,"cacheRead":1024,"cacheWrite":0,"cost":0,"calls":0,"replayed":false}
```

Inspect `summary.json`:

```json title="/tmp/demo-log/summary.json"
{
  "style": "pi",
  "tools": null,
  "bounded": null,
  "model": "glm-5.3-flash",
  "window": 131072,
  "thinking": "max",
  "exit": "completed",
  "durationMs": 8143,
  "turns": 4,
  "fuelUsed": 7,
  "finalContextTokens": 1300,
  "peakContextTokens": 1221,
  "llmCalls": 4,
  "toolCalls": 3,
  "toolErrors": 0,
  "fileReads": 0,
  "llmMs": 8091,
  "toolMs": 38,
  "cost": 0,
  "tokens": {
    "input": 1514,
    "output": 290,
    "cacheRead": 2688,
    "cacheWrite": 0,
    "total": 4492
  },
  "compactionCount": 0,
  "compactions": [],
  "projections": 0,
  "contracts": {
    "violations": { "no-shrink": 0, "thrash": 0 },
    "viewViolations": { "no-shrink": 0, "thrash": 0 },
    "boundedFallbacks": 0,
    "boundedExceeded": 0,
    "viewBoundedFallbacks": 0,
    "postFractions": [],
    "meanPostFraction": null
  },
  "codemode": {
    "scripts": 0,
    "scriptErrors": 0,
    "nestedCalls": 0,
    "outputChars": 0,
    "nestedResultChars": 0,
    "outputToNestedRatio": null
  }
}
```

## Run a Custom Program File

Instead of `--style`, pass `--program` to load your own TypeScript file. Exporting `program(dsl)` receives the entire DSL namespace as an argument, so even the compiled `./dist/dslh` binary can run your file with zero imports:

```ts title="my-agent.ts"
import type * as DSL from "./src/dsl";

export const program = (d: typeof DSL) =>
  d.agent({
    view: d.maskObservations({ keepLast: 3 }),
    remember: d.truncate({ threshold: 0.7, target: 0.4 }),
  });
```

```bash
./dist/dslh --program my-agent.ts --instruction /tmp/demo-task.md --cwd /tmp/demo-repo
```

## Next Steps

- **[Choose and Combine Styles](./guides/choose-and-combine-styles)**: Mix `view` projections with `remember` compactions and override step parameters.
- **[Write Your Own Compaction](./guides/write-compaction)**: Author a custom compaction with `defineCompaction` in under 30 minutes.
- **[CLI, Events, and Logs Reference](./reference/cli-and-logs)**: See every `dslh` flag, exit code, and `summary.json` field.
