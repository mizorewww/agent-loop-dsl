#!/usr/bin/env bun
/** dslh — run an agent-loop-dsl style or program on one instruction. */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import * as dsl from "./dsl";
import { guard, initState, OutOfFuel, type IOLog, type State, type Step } from "./core";
import { piIO } from "./pi";

const USAGE = `dslh --style <${Object.keys(dsl.styles).join("|")}> | --program <file.ts>
     --instruction <file> [--model glm-5.3-flash] [--window 131072] [--fuel 1000]
     [--log <dir>] [--cwd <dir>] [--base-url URL] [--record <file>] [--replay <file>]`;

const { values: a } = parseArgs({
  options: {
    style: { type: "string" }, program: { type: "string" }, instruction: { type: "string" },
    model: { type: "string", default: "glm-5.3-flash" }, window: { type: "string", default: "131072" },
    fuel: { type: "string", default: "1000" }, log: { type: "string" }, cwd: { type: "string" },
    "base-url": { type: "string" }, record: { type: "string" }, replay: { type: "string" }, help: { type: "boolean" },
  },
});
if (a.help || !a.instruction || !(a.style || a.program)) { console.error(USAGE); process.exit(a.help ? 0 : 64); }

async function loadProgram(): Promise<Step> {
  if (a.style) {
    const s = dsl.styles[a.style];
    if (!s) throw new Error(`unknown style "${a.style}"`);
    return s;
  }
  const mod = await import(resolve(a.program!));
  if (typeof mod.program === "function") return mod.program(dsl);
  if (typeof mod.default === "function") return mod.default;
  throw new Error("program must export `default: Step` or `program(dsl): Step`");
}

const t0 = Date.now();
const logDir = a.log ? resolve(a.log) : undefined;
if (logDir) mkdirSync(logDir, { recursive: true });
const stats = { llmCalls: 0, toolCalls: 0, toolErrors: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, compactions: [] as unknown[] };

function log(event: string, data: Record<string, unknown> = {}) {
  const line = { t: Date.now() - t0, event, ...data };
  if (logDir) appendFileSync(`${logDir}/events.jsonl`, JSON.stringify(line) + "\n");
  if (event === "llm") {
    stats.llmCalls++;
    stats.input += Number(data.in ?? 0); stats.output += Number(data.out ?? 0);
    stats.cacheRead += Number(data.cacheRead ?? 0); stats.cacheWrite += Number(data.cacheWrite ?? 0);
  } else if (event === "tool") { stats.toolCalls++; if (data.error) stats.toolErrors++; }
  else if (event === "compaction") stats.compactions.push(data);
  const brief = event === "llm" ? `in=${data.in} out=${data.out} calls=${data.calls} ${data.ms}ms`
    : event === "tool" ? `${data.name}${data.error ? " ERROR" : ""} ${data.ms}ms` : JSON.stringify(data);
  console.error(`[dslh] ${event} ${brief}`);
}

const window = Number(a.window), fuel = Number(a.fuel);
const record: IOLog = [];
const replay: IOLog | undefined = a.replay ? JSON.parse(readFileSync(a.replay, "utf8")) : undefined;
let state: State | undefined, exit = "error", code = 1, error: string | undefined;
let io: ReturnType<typeof guard> | undefined;

try {
  const apiKey = process.env.OLLAMA_API_KEY ?? process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("set OLLAMA_API_KEY (or OPENAI_API_KEY)");
  const baseUrl = a["base-url"] ?? process.env.OLLAMA_BASE_URL ?? process.env.OPENAI_BASE_URL ?? "https://ollama.com/v1";
  const cwd = resolve(a.cwd ?? process.cwd());
  io = guard(piIO({ model: a.model!, baseUrl, apiKey, cwd, window, log }), { fuel, record, replay });
  const main = await loadProgram();
  const task = readFileSync(a.instruction, "utf8");
  log("start", { style: a.style ?? a.program, model: a.model, window, fuel, cwd });
  state = await main(initState(task), io);
  exit = state.reason ?? "completed"; code = 0;
} catch (e) {
  error = e instanceof Error ? e.message : String(e);
  if (e instanceof OutOfFuel) { exit = "out_of_fuel"; code = 2; }
  log("error", { error });
} finally {
  const summary = {
    style: a.style ?? a.program, model: a.model, window, exit, error, durationMs: Date.now() - t0,
    turns: state?.turn ?? null, fuelUsed: io ? fuel - io.fuelLeft() : 0,
    finalContextTokens: state && io ? io.tokens(state.messages) : null,
    llmCalls: stats.llmCalls, toolCalls: stats.toolCalls, toolErrors: stats.toolErrors,
    tokens: { input: stats.input, output: stats.output, cacheRead: stats.cacheRead, cacheWrite: stats.cacheWrite, total: stats.input + stats.output + stats.cacheRead + stats.cacheWrite },
    compactionCount: stats.compactions.length, compactions: stats.compactions,
  };
  if (logDir) writeFileSync(`${logDir}/summary.json`, JSON.stringify(summary, null, 2));
  if (a.record) writeFileSync(a.record, JSON.stringify(record));
  console.error(`[dslh] exit=${exit} turns=${summary.turns} llm=${stats.llmCalls} tools=${stats.toolCalls} compactions=${stats.compactions.length}`);
  process.exit(code);
}
