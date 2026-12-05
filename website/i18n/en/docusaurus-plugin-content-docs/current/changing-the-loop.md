---
id: changing-the-loop
title: Changing the loop in four levels
sidebar_position: 5
---

Many agent frameworks hard-code a single outer loop inside an engine class and expose only a handful of boolean flags in a config file. If you want to sample two candidate replies per turn or force a test run before exiting, you end up forking the framework. Because steps, roles, and whole agents in `agent-loop-dsl` are ordinary typed TypeScript functions, you choose how deep your change goes. Every example here uses the public exports of `src/dsl.ts`, passes `tsc --noEmit`, and runs directly through `dslh --program`.

## Level 1: tune parameters and combine steps

The lightest change requires no custom control flow at all: you adjust the numeric thresholds of built-in steps or combine steps from different harnesses inside `agent({...})`. Since `init`, `view`, and `remember` accept either one `Rewrite` or an array of them, a single agent can mask older tool outputs in `view` while also running window-triggered summarization in `remember`. All eight built-in styles live at this level, each stating in a few lines where it differs from the default coding agent.

When you want to test a new compaction heuristic, you can write a ten-line step with `defineCompaction` and drop it straight into `agent({...})`. The snippet below configures tighter parameters on `maskObservations` and `piCompact`, then defines a custom `dropOldNote` compaction step that fires past 75% of the window and chains before `piCompact()`. Chained steps execute left to right, so `piCompact()` receives whatever messages remain after `dropOldNote` runs.

```ts
import { agent, defineCompaction, maskObservations, pastWindow, piCompact } from "./dsl";

// Tune built-in steps and combine view masking with remember summarization
export const concisePi = agent({
  view: maskObservations({ keepLast: 4 }),
  remember: piCompact({ reserve: 8_000, keepRecent: 12_000 }),
});

// Define a custom compaction step and chain it before piCompact
const dropOldNote = defineCompaction({
  name: "keep-recent-half",
  ...pastWindow(0.75),
  rewrite: (msgs) => (msgs.length > 6 ? [msgs[0]!, ...msgs.slice(-5)] : msgs),
});

export const chainedAgent = agent({ remember: [dropOldNote, piCompact()] });
```

## Level 2: replace one role function

When you want to change how the agent calls the model or executes tools without rewriting the rest of the cycle, you supply a custom function for one of the five roles. Each role has a one-line type signature; for instance, `Think = (context: Messages, ctx: Ctx) => Promise<AssistantMessage>` takes the turn's context view and returns one assistant reply. As long as your function matches that signature, overflow recovery, transcript updates, event logging, and replay keep working unchanged.

The `careful` agent below replaces the default `think: llm` with a two-sample `bestOfTwo` function. On every turn, it calls `llm` twice on the same context to produce candidates `a` and `b`, then uses a simple toy rule to pick whichever reply issued at least as many tool calls. In a real experiment you could swap that rule for a judge prompt or a syntax check, and every extra `llm` call automatically counts against fuel and token totals.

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

## Level 3: change control flow across turns inside a role

Some loop modifications depend on state carried across turns. Coding agents often edit a file and immediately declare the task finished without re-running the test suite to verify the fix. Catching that premature exit requires remembering whether verification has already happened in this run, intercepting the first attempt to stop, and pushing a follow-up prompt into the conversation so the loop takes another turn.

`verifyBeforeDone` below passes a factory function `agent(() => { ... })` so each task invocation gets a fresh `verified` boolean in its closure. Inside `stop`, any reply that still contains tool calls returns `false` as usual; the first time the model replies with zero tool calls, `stop` flips `verified = true`, pushes a user prompt onto `t.messages` asking the agent to run the tests once more, and returns `false` to keep the loop going. Only when the model finishes that verification pass and replies with zero tool calls a second time does `stop` return `true`.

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

## Level 4: write a standalone Program without agent()

If the architecture you want to test does not fit a single loop at all (for example, drafting a multi-step plan, handing each step to an isolated sub-agent, folding only each sub-agent's conclusion back into notes, and running a final check), you can skip `agent(...)` altogether and write a `Program = (task, run) => Promise<Result>` directly. `agent(...)` itself is only a convenience builder returning a `Program`, so a hand-written `Program` works identically with `dslh`, `guard`, and Harbor. At this level, built-in styles like `styles.pi` and the `loop()` function itself are ordinary async functions you can call in sequence or inside a `for` loop.

`planAndDelegate` below puts all of those pieces together. It first calls `askInContext` with tools off to get at most three numbered steps, then loops over those steps and invokes `styles.pi` as a sub-agent, passing the outer `run` handle straight through. Because the sub-agents share `run.io` with the parent program, every sub-agent call draws from the same fuel budget and appends to the same `IOLog` for deterministic replay. After each sub-agent returns, its long intermediate tool trace is discarded and only its final assistant reply is condensed into `notes`, before one direct `loop(...)` call verifies the repository and wraps up.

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

You can run any custom TypeScript file directly via `dslh --program <file.ts>` without registering it in `src/styles/`. Two export shapes are supported: when running from source with `bun src/cli.ts`, your file can `export default` a `Program` with normal imports; when running with a standalone compiled binary (`dist/dslh`) on a machine or container where the repository source tree is absent, your file can export `export const program = (dsl) => ...` instead. The CLI passes the entire `src/dsl.ts` namespace as `dsl`, so the external file needs zero runtime imports.

```ts
// my-agent.ts: zero runtime imports, loadable by a compiled dslh binary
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

Every example in the four levels above is written before a run starts, either by a person or by an outer search script. Runtime self-modification, where an agent edits its own `Program` while solving a task, is not implemented yet. Nothing in `World` or `IO` currently lets a running model inspect or replace its own loop or compaction code, and tool calls operate strictly inside the target `--cwd` workspace.

In the planned design, self-modification will stay behind the same host capability boundary instead of allowing arbitrary in-process monkey-patching (overwriting live functions in memory while the process is running). The host will expose an explicit capability such as `proposeProgram(source)`, run `tsc` and static checks on the proposed TypeScript source, and return compiler diagnostics as ordinary errors for the agent to fix. Validated programs will swap in only at clean boundaries between tasks or turns, where candidate rewrites can be compared via replay on recorded `IOLog` traces while budgets and graders stay on the host side.
