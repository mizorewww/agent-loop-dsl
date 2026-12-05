---
id: changing-the-loop
title: Changing the loop in four levels
sidebar_position: 5
---

Many agent frameworks lock a single outer loop inside an engine class and expose only a few boolean flags. If you want to sample two candidate replies per turn or require a test run before exiting, you have to copy and edit framework internals. In `agent-loop-dsl`, steps, roles, and full agents are plain typed TypeScript functions, so you pick how deep your change goes. Every example here uses public exports from `src/dsl.ts`, passes `tsc --noEmit`, and runs via `dslh --program`.

## Level 1: tune parameters and combine steps

The smallest change writes no control-flow code: you adjust numeric thresholds on built-in steps or combine steps inside `agent({...})`. The `init`, `view`, and `remember` slots each accept one function or an array of functions. A single agent can therefore mask older tool outputs in `view` and summarize history in `remember`. All eight built-in styles sit at this level, stating only the few lines where they differ from the defaults.

When you want to try a new compaction rule, you can write a short step with `defineCompaction` and pass it into the config. The snippet below sets tighter thresholds on `maskObservations` and `piCompact` first. Next, it defines `dropOldNote` to trim older middle turns once history passes 75% of the window. Arrays run left to right, so `piCompact()` receives the output returned by `dropOldNote`.

```ts
import { agent, defineCompaction, maskObservations, pastWindow, piCompact } from "./dsl";

// Tune built-in steps and combine view masking with remember summarization
export const concisePi = agent({
  view: maskObservations({ keepLast: 4 }),
  remember: piCompact({ reserve: 8_000, keepRecent: 12_000 }),
});

// Define a custom compaction step and run it before piCompact
const dropOldNote = defineCompaction({
  name: "keep-recent-half",
  ...pastWindow(0.75),
  rewrite: (msgs) => (msgs.length > 6 ? [msgs[0]!, ...msgs.slice(-5)] : msgs),
});

export const chainedAgent = agent({ remember: [dropOldNote, piCompact()] });
```

## Level 2: replace one role function

If you only want to change how the agent calls the model or runs tools, you can replace one of the five role functions. Each role has a concise type signature, such as `Think` taking the turn's `context` view and returning an assistant reply. As long as your function matches that type, overflow recovery, transcript updates, event tallying, and replay work unchanged.

The `careful` agent below replaces `think: llm` with a two-sample `bestOfTwo` function. On each turn, it calls `llm` twice on the same context to produce candidates `a` and `b`. It then uses a simple heuristic to pick whichever reply issued at least as many tool calls. In a full experiment you can replace that heuristic with a scoring prompt or syntax check, and extra calls count toward fuel and cost automatically.

```ts
import { agent, llm, piCompact, toolCalls, type Think } from "./dsl";

const bestOfTwo: Think = async (context, ctx) => {
  const a = await llm(context, ctx);
  const b = await llm(context, ctx);
  return toolCalls(a).length >= toolCalls(b).length ? a : b;
};

export const careful = agent({
  think: bestOfTwo,
  remember: piCompact(),
});
```

## Level 3: use state across turns to change control flow

Some modifications keep state across turns to decide when the loop continues or stops. Coding agents often edit a file and declare the task done right away without re-running the test suite. To catch that early exit, a role can record whether verification has run yet and append a follow-up prompt on the first stop attempt.

`verifyBeforeDone` below passes a factory `agent(() => { ... })` so each run gets its own `verified` boolean in a fresh closure. Inside `stop`, any reply with tool calls returns `false` as usual. On the first reply with no tool calls, `stop` sets `verified = true`, pushes a prompt onto `t.messages` asking for a test run, and returns `false`. Once the model finishes that check and replies without tool calls a second time, `stop` returns `true`.

```ts
import { agent, piCompact, toolCalls, user } from "./dsl";

export const verifyBeforeDone = agent(() => {
  let verified = false;
  return {
    remember: piCompact(),
    stop: (t) => {
      if (toolCalls(t.reply).length > 0) return false;
      if (verified) return true;
      verified = true;
      t.messages.push(
        user("Before finishing: run the tests once more and confirm they pass.", t.messages),
      );
      return false;
    },
  };
});
```

## Level 4: write a standalone multi-stage Program without agent()

Some workflows do not fit a single loop, such as drafting a plan, delegating each step to an isolated sub-agent, folding short conclusions, and verifying at the end. For those cases, skip `agent(...)` and write an async `Program` function directly. `agent(...)` is just a helper returning a `Program`, so hand-written `Program` functions load the exact same way in `dslh`, `guard`, and Harbor. Built-in styles like `styles.pi` and `loop()` are plain functions that you can call in sequence or inside a loop.

In `planAndDelegate` below, the program first calls `askInContext` with tools off to draft up to three numbered steps. Next, it iterates through those steps and calls `styles.pi` as a sub-agent using the outer `run` handle. Because every sub-agent shares `run.io` with the parent, all calls share the same fuel limit and the same `IOLog` for offline replay. After each sub-agent returns, the parent drops its intermediate tool trace, records only its final reply in `notes`, and runs `loop(...)` once to verify.

```ts
import {
  askInContext, direct, handoffMessage, llm, loop, maskObservations,
  noToolCalls, piCompact, runTools, styles, user, type Ctx, type Program,
} from "./dsl";

export const planAndDelegate: Program = async (task, run) => {
  const ctx: Ctx = {
    io: run.io,
    tools: run.tools ?? direct,
    system: "You are a coding agent.",
    window: run.window ?? 65_536,
    turn: 0,
    signal: run.signal,
  };
  const plan = await askInContext([user(task)], "Write a numbered plan with at most 3 steps. No tool calls.", ctx);
  const steps = plan.split("\n").filter((l) => /^\s*\d+[.)]/.test(l)).slice(0, 3);

  let notes = "";
  for (const step of steps) {
    const sub = await styles.pi!(
      `${task}\n\nOverall plan:\n${plan}\n\nDo ONLY this step: ${step}\nNotes so far:\n${notes}`,
      run,
    );
    const last = sub.messages.findLast((m) => m.role === "assistant");
    notes += `\n- ${step} -> ${last ? JSON.stringify(last.content).slice(0, 200) : "(no answer)"}`;
  }

  const final = [
    user(task),
    handoffMessage("delegation-notes", `Work done by sub-agents:${notes}\nVerify and finish.`, []),
  ];
  return loop(
    { view: maskObservations({ keepLast: 5 }), think: llm, act: runTools(), stop: noToolCalls, remember: piCompact() },
    final,
    ctx,
  );
};
```

## Loading custom files with dslh --program

Once you write a custom `.ts` file, pass it to `dslh --program <file.ts>` without editing `src/styles/`. When running from source with `bun src/cli.ts`, the file can `export default` a `Program` with ordinary imports. When running with a compiled binary (`dist/dslh`) inside a container that has no source checkout, export `export const program = (dsl) => ...` instead. The CLI passes the full `src/dsl.ts` namespace as `dsl` so no runtime module resolution is needed. The example below also uses `d.bounded(...)` to cap post-compaction context at 70% of the window (explained on [Theory](./theory.md)).

```ts
// my-agent.ts: uses no runtime module imports, loadable by a compiled dslh binary
import type * as DSL from "./src/dsl";

export const program = (d: typeof DSL) =>
  d.agent({
    view: d.maskObservations({ keepLast: 4 }),
    remember: d.bounded(d.piCompact(), { limit: 0.7 }),
  });
```

```bash
bun --env-file=.env src/cli.ts \
  --program ./my-agent.ts \
  --instruction task.md \
  --cwd ./repo \
  --window 65536 \
  --log runs/custom
```

## Not implemented yet: runtime self-modification

All four levels above are written before a run starts, either by a person or by an outer search script. Runtime self-modification, where an agent edits its own `Program` while solving a task, is not implemented yet. Nothing in `World` or `IO` lets a running model inspect or replace its own loop code, and tool calls act only inside `--cwd`.

The planned design avoids in-process monkey-patching (overwriting live functions in memory while the process runs). Instead, the host will expose an explicit capability such as `proposeProgram(source)` that runs `tsc` checks first and returns compiler errors as ordinary error values. Validated programs will swap in at safe boundaries between tasks or turns via an outer `Program`. Candidate rewrites can then be compared by replaying recorded `IOLog` traces while graders and budgets remain on the host side.
