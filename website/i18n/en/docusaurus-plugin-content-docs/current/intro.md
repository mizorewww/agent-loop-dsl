---
id: intro
title: What this project is
sidebar_position: 1
---

A large language model (LLM) on its own is a text completion function: you send a conversation history, and it returns one reply. To let a model fix a software bug on its own, an outer program checks each reply for a "tool call," which is a structured request to run a shell command or read and edit a file. The outer program executes that command on the machine, appends the output to the conversation, and calls the model again. That repeating cycle of calling the model, running tools, recording results, and checking whether the job is done is called an "agent loop." `agent-loop-dsl` is a small TypeScript library built on [`pi-sdk`](https://github.com/earendil-works/pi) for writing these loops as plain, composable functions.

Once a task runs for more than a few dozen steps, the loop hits a hard memory ceiling. Every model call must include the original task description, earlier replies, and earlier tool outputs, and the maximum amount of text a model can accept in one call is its "context window" (measured in "tokens," where one token is roughly three to four characters of English code or terminal output). Searching a repository and running test suites can dump tens of thousands of lines into the history within minutes. Before the conversation outgrows the window, the outer program has to shorten, hide, or drop older messages, a process known as "context compaction."

## Why whole-product leaderboards mix up variables

Public coding-agent benchmarks such as SWE-bench and [FrontierHarness Eval](https://frontierharness.org) compare finished software products end to end, and practitioners usually call everything wrapped around the model the "harness." When Claude Code, Codex, SWE-agent, and Gemini CLI post different scores on the same benchmark, four things vary at the same time. Each product sends a different system prompt (the standing instructions given to the model), exposes different tool schemas and output truncation rules, runs a different outer control loop, and applies a different context compaction rule when history grows long. Because all four pieces change together, a leaderboard score alone cannot tell you whether an improvement came from prompt wording, tool design, or compaction logic.

`agent-loop-dsl` holds the shared substrate constant so loop structure and context compaction are the only things that move. Every style in this repository uses the same `pi-sdk` model client, the same default system prompt, and the same four coding tools: `bash` for running commands, `read` for reading files, `edit` for patching files, and `write` for creating files. With those pieces fixed, the differences between real-world harnesses shrink to a few lines of TypeScript configuration. Researchers can switch styles or shrink the context window under identical conditions and measure what each loop or compaction rule actually changes.

## Two styles side by side

The two files below are the actual `src/styles/swe-agent.ts` and `src/styles/codex.ts` implementations from this repository. Both call `agent(...)` to build a complete coding agent on top of the same model client and four tools, and they differ only in how they manage a growing conversation. `swe-agent` leaves the saved conversation history untouched, and in `view` it hides older tool outputs from the model on each turn so only the five newest outputs appear in full. `codex` leaves `view` alone, and in `remember` it waits until the history passes 90% of the context window before asking the model for a handoff summary that replaces older turns.

```ts
// src/styles/swe-agent.ts
import { agent } from "../agent";
import { maskObservations } from "../steps/compaction/mask-observations";

export default agent({ view: maskObservations({ keepLast: 5 }) });
```

```ts
// src/styles/codex.ts
import { agent } from "../agent";
import { codexCompact } from "../steps/compaction/codex";

export default agent({ remember: codexCompact({ threshold: 0.9 }) });
```

Both files export a value of the same function type, `Program`, so the CLI runner, the offline test suite, and the container benchmark adapter load them the exact same way. Because a compaction rule is an ordinary function from a message array to a new message array, you can combine `swe-agent` view masking with `pi` or `codex` summarization inside one agent. Richer control flows, such as drafting an upfront plan, nudging the model after repeated tool errors, or delegating subtasks to sub-agents, use the same function types without touching the runner. Every external call passes through a single host wrapper that records events, counts fuel, and supports deterministic replay.

## Quick start and repository layout

This repository uses [Bun](https://bun.sh) as its TypeScript runtime and package manager, and its command-line runner is called `dslh`. After installing dependencies, you can run the offline test suite right away against a scripted fake environment without any API credentials. To run a real task on a local folder, set `OLLAMA_BASE_URL` and `OLLAMA_API_KEY` in `.env` for an OpenAI-compatible model endpoint, pass a task instruction file, pick a style, and set `--window` to the token budget that compaction triggers should measure against. Each run writes structured call logs, compaction records, and token totals to the directory passed to `--log`.

```bash
bun install
bun run typecheck && bun test

# Run the pi style on task.md inside ./repo with a 65,536-token compaction window
bun --env-file=.env src/cli.ts \
  --style pi \
  --model deepseek-v4.1-flash:1017 \
  --instruction task.md \
  --cwd ./repo \
  --window 65536 \
  --log runs/demo
```

The codebase splits into small directories by responsibility, so you can read it from the inside out in one sitting. Starting with `src/core/types.ts` and `src/loop.ts` gives you the entire type vocabulary and turn cycle. Those core files fit in under two hundred lines, while each product style and compaction operator lives in its own standalone file.

```text
src/core/       Core types (World, IO, Ctx, Rewrite, Program) and the guard/tally runtime
src/loop.ts     The five-role agent loop and its context-overflow recovery branch
src/agent.ts    agent(spec) builder: coding-agent defaults, step arrays, per-run closures
src/steps/      Reusable steps: init/ view/ think/ act/ stop/ remember/ compaction/ tools/
src/styles/     Eight built-in styles (pi, codex, claude-code, gemini-cli, swe-agent, plan-execute, and two codemode variants)
src/lib/        Message helpers and the shared vocabulary for writing compaction steps
src/pi.ts       pi-sdk adapter: model resolution, retries, four coding tools, readFile
src/cli.ts      dslh CLI entry point: flag parsing, JSONL events, session transcripts
test/           Deterministic offline tests against a scripted fake world (fakeIO)
harbor/         Local Docker adapter for running FrontierHarness Eval v1.1
```

If you are new to agent codebases, start with [Core concepts and the loop](./concepts.md) to see how capabilities, the five roles, and `view` versus `remember` fit together. To compare how real coding harnesses compress history or batch tool calls in JavaScript, read [Built-in styles and compaction](./styles.md) and [Code mode](./codemode.md). When you are ready to modify control flow or write a multi-agent workflow, walk through the runnable examples in [Changing the loop in four levels](./changing-the-loop.md). For formal guarantees and compaction bounds, benchmark execution, and academic context, see [Theory](./theory.md), [Running, logs, and experiments](./running-and-experiments.md), and [Related work](./related-work.md).
