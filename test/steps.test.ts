import { describe, expect, test } from "bun:test";
import { initState, type AgentMessage, type State } from "../src/core";
import { textOf, toolCalls, user } from "../src/lib/msg";
import { systemPrompt } from "../src/steps/init/system-prompt";
import { plan } from "../src/steps/init/plan";
import { identity } from "../src/steps/view/identity";
import { maskObservations } from "../src/steps/view/mask-observations";
import { showPlan } from "../src/steps/view/show-plan";
import { llm } from "../src/steps/think/llm";
import { runTools } from "../src/steps/act/run-tools";
import { append } from "../src/steps/remember/append";
import { piCompact } from "../src/steps/remember/pi-compact";
import { codexCompact } from "../src/steps/remember/codex-compact";
import { claudeCodeCompact } from "../src/steps/remember/claude-code-compact";
import { geminiCompact } from "../src/steps/remember/gemini-compact";
import { openhandsCompact } from "../src/steps/remember/openhands-compact";
import { truncate } from "../src/steps/remember/truncate";
import { reflectOnErrors } from "../src/steps/remember/reflect-on-errors";
import { noToolCalls } from "../src/steps/next/no-tool-calls";
import { assistant, call, fakeIO } from "./fake";

/** A transcript of n tool turns with ~3k-token outputs. */
async function history(n: number, io = fakeIO()): Promise<State> {
  const msgs: AgentMessage[] = [user("fix the bug")];
  for (let k = 0; k < n; k++) {
    const c = call(`c${k}`, "read", { path: `f${k}.py` });
    msgs.push(assistant([{ type: "text", text: `step ${k}` }, c]), await io.tool(c));
  }
  return { ...initState(""), messages: msgs, context: msgs };
}

describe("init", () => {
  test("systemPrompt sets the prompt", async () => expect((await systemPrompt("hi")(initState("t"), fakeIO())).system).toBe("hi"));
  test("plan stores a plan without tools", async () => {
    const io = fakeIO();
    const s = await plan(initState("t"), io);
    expect(s.mem.plan).toContain("SUMMARY"); // the fake answers meta prompts with a summary text
    expect(io.requests[0]!.tools).toBeFalsy();
  });
});

describe("view (non-destructive)", () => {
  test("identity leaves state alone", async () => { const s = initState("t"); expect(await identity(s, fakeIO())).toBe(s); });
  test("maskObservations hides old outputs in context only, keeps first and last n", async () => {
    const s = await history(8);
    const v = await maskObservations(3)(s, fakeIO());
    const obs = v.context.filter((m) => m.role === "toolResult").map(textOf);
    expect(obs.filter((t) => t.startsWith("Old environment output")).length).toBe(4); // 8 − first − last 3
    expect(obs[0]).not.toStartWith("Old");
    expect(obs.slice(-3).every((t) => !t.startsWith("Old"))).toBe(true);
    expect(v.messages).toBe(s.messages); // transcript untouched
    expect(s.messages.filter((m) => m.role === "toolResult").every((m) => !textOf(m).startsWith("Old"))).toBe(true);
  });
  test("showPlan pins the plan", async () => {
    const s = await showPlan({ ...initState("t"), mem: { plan: "1. x" } }, fakeIO());
    expect(textOf(s.context[0]!)).toContain("1. x");
  });
});

describe("think / act / remember / next", () => {
  test("llm puts the answer in fresh; runTools executes its calls; append remembers; next continues", async () => {
    const io = fakeIO();
    let s = { ...initState("t"), context: initState("t").messages };
    s = await llm(s, io);
    expect(toolCalls(s.fresh[0]!).length).toBe(1);
    s = await runTools()(s, io);
    expect(s.fresh.map((m) => m.role)).toEqual(["assistant", "toolResult"]);
    s = await append(s, io);
    expect(s.messages.length).toBe(3);
    expect((await noToolCalls(s, io)).done).toBe(false);
  });
  test("noToolCalls stops on a plain answer", async () => {
    const s = await noToolCalls({ ...initState("t"), fresh: [assistant([{ type: "text", text: "done" }])] }, fakeIO());
    expect(s.done).toBe(true);
    expect(s.reason).toBe("completed");
  });
  test("runTools in parallel", async () => {
    const a = assistant([call("a", "bash", {}), call("b", "bash", {})]);
    const s = await runTools({ parallel: true })({ ...initState("t"), fresh: [a] }, fakeIO());
    expect(s.fresh.length).toBe(3);
  });
  test("reflectOnErrors nudges after k errors in a row", async () => {
    const io = fakeIO({ toolError: true });
    let s = initState("t");
    for (let i = 0; i < 3; i++) s = await reflectOnErrors(3)({ ...s, fresh: [await io.tool(call(`e${i}`, "bash", {}))] }, io);
    expect(textOf(s.messages.at(-1)!)).toContain("3 tool errors in a row");
  });
});

const compactors = {
  pi: piCompact(), codex: codexCompact(), "claude-code": claudeCodeCompact(), gemini: geminiCompact(),
  openhands: openhandsCompact(), truncate: truncate(),
};

describe("remember (destructive compaction)", () => {
  for (const [name, step] of Object.entries(compactors)) {
    test(`${name}: fires over its threshold and shrinks the transcript`, async () => {
      const io = fakeIO({ window: 16_000 });
      const s = await history(10, io);
      const before = io.tokens(s.messages);
      const t = await step(s, io);
      const ev = io.events.find((e) => e.event === "compaction");
      expect(ev?.data?.kind).toBeDefined();
      expect(io.tokens(t.messages)).toBeLessThan(before);
      expect(t.mem.compactions).toBe(1);
      expect(t.messages[0]!.role === "toolResult").toBe(false);
    });
    test(`${name}: does nothing under its threshold`, async () => {
      const io = fakeIO({ window: 1_000_000 });
      const s = await history(10, io);
      expect(await step(s, io)).toBe(s);
      expect(io.requests.length).toBe(0);
    });
  }
  test("pi keeps a compactionSummary message plus the recent tail", async () => {
    const io = fakeIO({ window: 16_000 });
    const t = await piCompact()(await history(10, io), io);
    expect(t.messages[0]!.role).toBe("compactionSummary");
    expect(t.messages.at(-1)!.role).toBe("toolResult");
  });
  test("claude-code re-reads recently touched files", async () => {
    const io = fakeIO({ window: 16_000 });
    const t = await claudeCodeCompact()(await history(10, io), io);
    expect(t.messages.filter((m) => textOf(m).startsWith("Note: f")).length).toBe(5);
  });
});
