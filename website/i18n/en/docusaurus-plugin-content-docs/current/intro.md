---
id: intro
title: What this project is
sidebar_position: 1
---

A large language model (LLM) on its own is a stateless text completion function. You send it a conversation history, and it returns one reply without running programs or editing files on disk. To let a model fix a software bug by itself, an outer program checks each reply for a "tool call". A tool call is a structured request from the model, such as asking to run a shell command or read a file.

The outer program executes that request locally, appends the output to the conversation history, and calls the model again. That repeating cycle of calling the model, running tools, appending outputs, and checking whether the task is done is an "agent loop". [`pi-sdk`](https://github.com/earendil-works/pi) is an open-source TypeScript toolkit that provides model clients and terminal coding tools. `agent-loop-dsl` builds on `pi-sdk` so you can write agent loops as plain, composable functions.

Once a task runs for dozens of steps, the conversation history approaches the model's input limit. Every model call must resend the task prompt, prior replies, and prior tool outputs together. The maximum input length a model accepts in one call is its "context window". Window size is measured in tokens, where one token is roughly three to four characters of English code. Because searching files and running tests produce long logs, the outer program must shorten, hide, or drop older messages, a step called "context compaction".

## Why whole-product leaderboards mix up variables

Public coding-agent benchmarks such as SWE-bench and [FrontierHarness Eval](https://frontierharness.org) evaluate finished software products end to end. Engineers call all the control software wrapped around the model the "harness". When Claude Code, Codex, SWE-agent, and Gemini CLI get different scores on the same benchmark, four design choices vary at once.

First, each product sends its own "system prompt", the standing instructions given to the model. Second, each product exposes different tool schemas and output truncation limits. Third, their outer loops plan and stop differently, and fourth, each one compacts long histories with a different rule. When all four choices change together, a score difference cannot tell you whether a gain came from prompt wording or from a compaction rule.

`agent-loop-dsl` holds the shared base constant so loop control flow and context compaction are the only variables that move. Every style shares the same `pi-sdk` model client, the same default system prompt, and the same four coding tools. Those four tools are `bash` for shell commands, `read` for reading files, `edit` for patching files, and `write` for writing files. On that fixed base, researchers can swap styles or shrink the context window to measure what a single loop or compaction rule changes.

## Two styles side by side

The two files below are the complete `src/styles/swe-agent.ts` and `src/styles/codex.ts` styles from this repository. Both call `agent(...)` to build a coding agent on top of the same model client and four tools. They differ only in how they handle a growing conversation history.

`swe-agent` hides older tool outputs inside `view`, the temporary message list built for the current turn. On each turn the model sees only the five newest tool results in full, while the saved history stays unchanged. `codex` checks history size inside `remember`, the post-turn step that updates saved history. Once the conversation passes 90% of the window, `codex` asks the model for a handoff summary that replaces older turns.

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

Both files export a function of type `Program`, which takes a task string and a runtime handle and returns the run result. The CLI runner, the offline test suite, and the container benchmark adapter all load `Program` values the same way. Because a compaction step is a plain function over message arrays, you can combine view masking and summarization in one agent. Upfront planning, error-streak reminders, and sub-agent delegation also use the same function types. Every external call goes through one host wrapper that tracks token cost and supports offline replay.

## Quick start and repository layout

This repository uses [Bun](https://bun.sh) as its runtime and package manager, and its CLI entry point is `dslh`. After installing dependencies, you can run the offline test suite right away. The tests run against a scripted fake environment (`fakeIO`) and need no API keys.

To run a real task on a local folder, set `OLLAMA_BASE_URL` and `OLLAMA_API_KEY` in `.env` for an OpenAI-compatible endpoint. Next, pass a task file, target directory, style name, and the `--window` token budget used by compaction triggers. When the run finishes, `--log` holds line-delimited JSON (JSONL) event logs and a summary file.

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

The source tree splits into small directories by role, and the core types plus main loop fit in under two hundred lines. Reading `src/core/types.ts` and `src/loop.ts` first gives you the full message flow. Product-specific compaction steps and "code mode" (`codemode`, where the model calls tools from short JavaScript scripts) each live in separate files.

```text
src/core/       Core types (World, IO, Ctx, Rewrite, Program) and the guard/tally runtime
src/loop.ts     The five-role agent loop and its context-overflow recovery branch
src/agent.ts    agent(spec) builder: coding-agent defaults, step arrays, per-run closures
src/steps/      Reusable steps: init/ view/ think/ act/ stop/ remember/ compaction/ tools/
src/styles/     Eight built-in styles (pi, codex, claude-code, gemini-cli, swe-agent, plan-execute, and two codemode variants)
src/lib/        Message helpers and shared helpers for writing compaction steps
src/pi.ts       pi-sdk adapter: model resolution, retries, four coding tools, readFile
src/cli.ts      dslh CLI entry point: flag parsing, JSONL event logs, session records
test/           Deterministic offline tests against a scripted fake environment (fakeIO)
harbor/         Local Docker adapter for running FrontierHarness Eval v1.1
```

If you are new to agent codebases, start with [Core concepts and the loop](./concepts.md) to learn the external call interface, the five loop roles, and `view` versus `remember`. To compare how built-in styles compact history or run scripted tool calls, read [Built-in styles and compaction](./styles.md) and [Code mode](./codemode.md). When you want to customize control flow, try the runnable examples in [Changing the loop in four levels](./changing-the-loop.md). For static analysis limits, post-compaction size guarantees (compaction contracts), and benchmark runs, see [Theory](./theory.md), [Running, logs, and experiments](./running-and-experiments.md), and [Related work](./related-work.md).
