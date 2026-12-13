---
id: concepts
slug: /concepts
title: Concepts
description: Explicit start() loops, history vs context vs IOLog vs turn events, view and remember, and the io boundary.
---

An agent is an async function of type `Program`. The [Introduction](./intro) shows a complete loop using `start(task, run)`. Its structure takes inspiration from `mini-swe-agent`. The built-in `swe-agent` style has a separate purpose. It masks older tool results with `maskObservations`.

## Tracing One Full Turn

```mermaid
flowchart TD
  Start["history = [session.task]"] --> View["1. context = session.view(history, turn, ...)"]
  View --> Query["2. reply = session.query(context)"]
  Query --> Ovf{"session.isOverflow(reply)?"}
  Ovf -- "Yes" --> Recover["smaller = session.recover(history, turn, ...)"]
  Recover --> Shrunk{"Shrank and <= 2 retries?"}
  Shrunk -- "Yes" --> Reassign["history = smaller"]
  Reassign --> View
  Shrunk -- "No" --> ExitOvf["Return reason: context_overflow"]
  Ovf -- "No" --> Exec["3. results = session.execute(reply, context, turn)"]
  Exec --> Append["4. history = [...history, reply, ...results]"]
  Append --> Stop{"5. toolCalls(reply).length === 0?"}
  Stop -- "Yes" --> ExitOk["Return reason: completed"]
  Stop -- "No" --> Remember["6. history = session.remember(history, turn, ...)"]
  Remember --> View
```

| Concept | Role and lifecycle |
| :--- | :--- |
| **`history`** | The program's transcript array (`Messages`), appended each turn and optionally compacted by `session.remember` or `session.recover`. It is a normal JS array reference — user code can mutate it directly. |
| **`context`** | The message input sent to the model this turn: `history` as-is, or `const context = await session.view(history, turn, ...)` passed to both `session.query(context)` and `session.execute(reply, context, turn)`. Always append only to `history`. |
| **`IOLog`** | Written only when `--record` is enabled; records only mediated `run.io` calls (`llm`, `tool`, `read`, `script` — not `turn`). One turn often produces multiple entries. |
| **`turn` event** | A separate event used for the session transcript and stats. `session.query` does not commit a turn; every `session.execute` emits 1 `turn` event (even on a final text-only reply where `results` is `[]`). |

## `view`, `remember`, and `recover`

All three take `Rewrite = (msgs: Messages, ctx: Ctx) => Messages | Promise<Messages>`:

| Dimension | `session.view` (projection) | `session.remember` (history rewrite) |
| :--- | :--- | :--- |
| **Effect on `history`** | Leaves `history` untouched; produces this turn's `context`. | Reassign the returned array to `history`. |
| **Timing & stats** | Before `query`; increments `projections` in `summary.json`. | End of non-stopping turns, wrapped by `run.remember` (`--bounded`); logged in `compactions`. |
| **Prompt cache** | Editing older messages each turn invalidates the prefix from that point on. | Stays append-only between compactions for high cache hit rates. |
| **Built-in steps** | `maskObservations`, `showPlan` | `piCompact`, `codexCompact`, `claudeCodeCompact`, `geminiCompact`, `truncate`, `bounded`, `reflectOnErrors` |

- **Overflow recovery**: When `session.isOverflow(reply)` is `true`, skip `execute` and call `session.recover(history, turn, rewrite?)` (runs with `overflow: true`). If it shrinks and consecutive overflows are `<= 2`, it returns the smaller `Messages`; otherwise it returns `undefined` so you exit with `context_overflow`. `session.execute` resets the streak.
- **Optional array & `--bounded`**: Both `remember` and `recover` accept omitted (identity), a single `Rewrite`, or `Rewrite[]`, wrapped by `run.remember` (`--bounded`) — so `recover` can help even for `none`.

## `Program` and the `io` Boundary

`type Program = (task: string, run: Run) => Promise<Result>` routes mediated side effects through `run.io` (a `World` wrapped by `guard()`):

| Method | Purpose | Fuel |
| :--- | :--- | :--- |
| `io.llm(req, signal?)` | Makes one model call. | 1 |
| `io.tool(call, ctx, signal?)` | Runs one declared tool (`bash`, `read`, `edit`, `write`). | 1 |
| `io.readFile(path, signal?)` | Reads a workspace file directly (used by `claudeCodeCompact`). | 1 |
| `io.script(call, run)` | Runs one `codemode` script (nested `io.tool` calls counted separately). | 1 + nested |
| `io.emit(event)` | Emits typed `Event` records (`turn`, `compaction`, etc.). | 0 |

- **Fuel meters mediated calls only**: Exhaustion throws `OutOfFuel` (CLI exit `2`); `guard()` does not guarantee termination of arbitrary TypeScript code that makes no `io` calls.
- **Replay (`--replay`)**: Matching finished `IOLog` entries return recorded results and **skip real file/shell side effects on disk**; on divergence, execution goes live (see [Record and Replay](./guides/record-and-replay)).
- **Composition & shortcut**: Invoke any built-in `styles` with the same `run` to share fuel and logs. For a standard single loop, `agent(spec)` remains an optional shortcut (see [Change the Loop](./changing-the-loop) and [Core API](./reference/agent-and-core)).
