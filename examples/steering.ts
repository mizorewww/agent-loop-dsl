import { piCompact, start, toolCalls, user, type Result, type Run } from "../src/dsl";

export default async function react(task: string, run: Run, inbox: string[] = []): Promise<Result> {
  const session = start(task, run);
  const compact = piCompact();
  const { signal } = run;
  let history = [session.task];

  for (let turn = 1; ; turn++) {
    signal?.throwIfAborted();
    const instruction = inbox.shift();
    if (instruction !== undefined) history = [...history, user(instruction, history)];

    const reply = await session.query(history);
    signal?.throwIfAborted();
    if (session.isOverflow(reply)) {
      const smaller = await session.recover(history, turn, compact);
      signal?.throwIfAborted();
      if (!smaller) return { messages: history, turns: turn, reason: "context_overflow" };
      history = smaller;
      continue;
    }

    // Finish this batch before delivering any new instructions.
    const results = await session.execute(reply, history, turn);
    signal?.throwIfAborted();
    history = [...history, reply, ...results];
    if (toolCalls(reply).length === 0 && inbox.length === 0) {
      return { messages: history, turns: turn, reason: "completed" };
    }

    history = await session.remember(history, turn, compact);
  }
}
