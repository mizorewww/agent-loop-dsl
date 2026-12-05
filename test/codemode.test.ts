/** Code mode: scripts run in the real QuickJS sandbox against the fake world. */
import { describe, expect, test } from "bun:test";
import { OutOfFuel, tally, type IOLog } from "../src/core/run";
import { agent } from "../src/agent";
import { codemode } from "../src/steps/tools/codemode";
import { maskObservations } from "../src/steps/compaction/mask-observations";
import { piCompact } from "../src/steps/compaction/pi";
import { claudeCodeCompact } from "../src/steps/compaction/claude-code";
import { textOf } from "../src/lib/msg";
import { styles } from "../src/styles";
import { assistant, call, fakeIO, plain, run } from "./fake";

const assistantCall = () => assistant([call("d0", "bash", { command: "ls" })]);

/** Each turn: run two tools in parallel, keep only the first line of each. */
const FILTER = (k: number) => `const [a, b] = await Promise.all([tools.bash({ command: "run ${k}" }), tools.read({ path: "f${k}.py" })]);
console.log("turn ${k}");
return [a.output.split("\\n")[0], b.split("\\n")[0]].join("\\n");`;

const only = agent({ tools: codemode({ mode: "only" }) });
const stats = (events: ReturnType<typeof fakeIO>["events"]) => { const t = tally(); events.forEach(t.add); return t.stats; };

describe("codemode", () => {
  test('mode "only" declares just the codemode tool, describing the nested tools; "on" adds it to the direct ones', async () => {
    const f = fakeIO({ turns: 1, script: FILTER });
    await run(only, "task", f.io);
    const decl = f.world.requests[0]!.tools!;
    expect(decl.map((t) => t.name)).toEqual(["codemode"]);
    expect(decl[0]!.description).toContain("### `bash`");
    expect(decl[0]!.description).toContain("bash(args: { command?: string; })");

    const g = fakeIO({ turns: 1 });
    await run(agent({ tools: codemode({ mode: "on" }) }), "task", g.io);
    expect(g.world.requests[0]!.tools!.map((t) => t.name)).toEqual(["bash", "read", "edit", "write", "codemode"]);
    expect(g.world.toolCalls[0]!.name).toBe("bash"); // the fake calls bash directly when it is declared
  });

  test('mode "only" refuses direct calls to the hidden tools, like an unknown tool in pi', async () => {
    const direct = (k: number) => (k === 0 ? assistantCall() : undefined);
    const f = fakeIO({ turns: 1, override: direct });
    const r = await run(only, "task", f.io);
    const res = r.messages.find((m) => m.role === "toolResult")!;
    expect(textOf(res)).toBe("Tool bash not found");
    expect(f.world.toolCalls.length).toBe(0);
  });

  test("nested calls go through io.tool: the world runs them, they burn fuel and are counted", async () => {
    const f = fakeIO({ turns: 3, script: FILTER, fuel: 100 });
    const r = await run(only, "task", f.io);
    expect(r.reason).toBe("completed");
    expect(f.world.toolCalls.map((c) => c.id)).toEqual(["c0/1", "c0/2", "c1/1", "c1/2", "c2/1", "c2/2"]);
    // 4 llm calls + 3 scripts + 6 nested calls
    expect(f.io.fuelLeft()).toBe(100 - 4 - 3 - 6);
    const s = stats(f.events).codemode;
    expect(s).toMatchObject({ scripts: 3, scriptErrors: 0, nestedCalls: 6 });
    expect(s.nestedResultChars).toBeGreaterThan(50 * s.outputChars);
    const nested = f.events.filter((e) => e.type === "tool");
    expect(nested.every((e) => e.type === "tool" && e.parent?.startsWith("c"))).toBe(true);
  });

  test("a script cannot swallow the fuel limit", async () => {
    const swallow = () => `try { await tools.bash({ command: "a" }); await tools.bash({ command: "b" }); } catch (e) {}\nreturn "ok";`;
    const f = fakeIO({ turns: 100, script: swallow, fuel: 4 });
    await expect(run(only, "task", f.io)).rejects.toBeInstanceOf(OutOfFuel);
  });

  test("only the script's output enters history", async () => {
    const f = fakeIO({ turns: 2, script: FILTER });
    const r = await run(only, "task", f.io);
    const results = r.messages.filter((m) => m.role === "toolResult");
    expect(results.map((m) => m.role === "toolResult" && m.toolCallId)).toEqual(["c0", "c1"]);
    expect(textOf(results[0]!)).toBe("Script completed\nOutput:\nbash line 0 " + "x".repeat(40) + "\nread line 0 " + "x".repeat(40)
      + "\n<console_output>\nturn 0\n</console_output>");
    expect(r.messages.some((m) => textOf(m).includes("line 199"))).toBe(false);
  });

  test("script errors come back as an error result that names the calls made", async () => {
    const fail = () => `await tools.bash({ command: "x" });\nthrow new Error("boom");`;
    const f = fakeIO({ turns: 1, script: fail });
    const r = await run(only, "task", f.io);
    const res = r.messages.find((m) => m.role === "toolResult")!;
    expect(res.role === "toolResult" && res.isError).toBe(true);
    expect(textOf(res)).toContain("Script failed");
    expect(textOf(res)).toContain("boom");
    expect(textOf(res)).toContain("bash (ok)");
    expect(stats(f.events).codemode.scriptErrors).toBe(1);
  });

  test("replay reproduces a codemode run without touching the world, with the same stats", async () => {
    const record: IOLog = [];
    const live = fakeIO({ record, turns: 4, script: FILTER });
    const a = await run(only, "task", live.io);
    expect(record.map((e) => e.kind).slice(0, 4)).toEqual(["llm", "script", "tool", "tool"]);
    const dead = { ...live.world, llm: () => { throw new Error("live llm"); }, tool: () => { throw new Error("live tool"); } };
    const replay = fakeIO({ world: dead, replay: record, script: FILTER });
    const b = await run(only, "task", replay.io);
    expect(plain(b.messages)).toEqual(plain(a.messages));
    expect(plain(stats(replay.events))).toEqual(plain(stats(live.events)));
    expect(replay.events.filter((e) => e.type === "script").every((e) => e.type === "script" && e.replayed)).toBe(true);
  });

  test("mask-observations and pi compaction work on codemode results (whole-output scripts)", async () => {
    const f = fakeIO({ turns: 12 });
    const masked = agent({ tools: codemode(), view: maskObservations({ keepLast: 5 }) });
    const r = await run(masked, "task", f.io, 12_000);
    expect(r.reason).toBe("completed");
    const last = f.world.requests.at(-1)!.messages.filter((m) => m.role === "toolResult");
    expect(last.filter((m) => textOf(m).startsWith("Old environment")).length).toBe(12 - 5);

    const g = fakeIO({ turns: 12 });
    const r2 = await run(styles["pi-codemode"]!, "task", g.io, 12_000);
    expect(r2.reason).toBe("completed");
    expect(g.compactions().some((e) => e.type === "compaction" && e.phase === "remember" && !e.error)).toBe(true);
    // the cut keeps codemode call/result pairs together
    const ids = new Set(r2.messages.flatMap((m) => (m.role === "assistant" ? m.content.filter((c) => c.type === "toolCall").map((c) => c.id) : [])));
    expect(r2.messages.every((m) => m.role !== "toolResult" || ids.has(m.toolCallId))).toBe(true);
  });

  test("pi and claude-code compaction see literal file paths inside scripts", async () => {
    const f = fakeIO({ turns: 12 });
    const r = await run(agent({ tools: codemode(), remember: claudeCodeCompact() }), "task", f.io, 12_000);
    expect(r.reason).toBe("completed");
    const reads = f.events.filter((e) => e.type === "read").map((e) => e.type === "read" && e.path);
    expect(reads.some((p) => typeof p === "string" && /^f\d+\.py$/.test(p))).toBe(true);

    const g = fakeIO({ turns: 12 });
    const r2 = await run(agent({ tools: codemode(), remember: piCompact() }), "task", g.io, 12_000);
    expect(r2.messages.some((m) => textOf(m).includes("<read-files>") && textOf(m).includes("f1.py"))).toBe(true);
  });
});
