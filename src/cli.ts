#!/usr/bin/env bun
/** dslh — run an agent-loop-dsl style or program on one instruction. */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import * as dsl from "./dsl";
import { guard, OutOfFuel, tally, type IOLog } from "./core/run";
import { contentText } from "@earendil-works/pi-ai";
import type { Event, Program, Result, Rewrite, Toolset } from "./core/types";
import { direct } from "./steps/tools/direct";
import { codemode } from "./steps/tools/codemode";
import { tokens } from "./lib/compaction";
import { toolCalls, user } from "./lib/msg";
import { ENDPOINT_SETTINGS, endpointConfig, piWorld, resolveModel } from "./pi";

const USAGE = `dslh --style <${Object.keys(dsl.styles).join("|")}> | --program <file.ts>
     --instruction <file> --model <provider/id from pi's catalog | model id on the OpenAI-compatible endpoint>
     [--window <tokens> (default: the model's context window)] [--fuel 3000]
     [--thinking off|minimal|low|medium|high|xhigh|max (default max)] [--tools direct|codemode-on|codemode-only (default: the style's)]
     [--bounded <limit: fraction of the window, or tokens> (wrap the style's remember in bounded())]
     [--log <dir>] [--cwd <dir>] [--timeout-ms N] [--record <file>] [--replay <file>]
  Endpoint model (any --model that is not in pi's catalog; flag or env, see .env.example):
     --base-url | OPENAI_BASE_URL (required)   --context-window | DSLH_MODEL_CONTEXT_WINDOW (required)
     --max-tokens | DSLH_MODEL_MAX_TOKENS (required)   --reasoning on|off | DSLH_MODEL_REASONING (default off)
     --thinking-levels | DSLH_MODEL_THINKING_LEVELS (e.g. xhigh=xhigh,max=max; default: OpenAI's levels)
     --price-input / --price-cached-input / --price-output | DSLH_MODEL_PRICE_* (USD per 1M tokens, default 0)
     API key: OPENAI_API_KEY`;

const { values: a } = parseArgs({
  options: {
    style: { type: "string" }, program: { type: "string" }, instruction: { type: "string" },
    model: { type: "string" }, window: { type: "string" },
    ...Object.fromEntries(Object.values(ENDPOINT_SETTINGS).map(([flag]) => [flag, { type: "string" as const }])),
    fuel: { type: "string", default: "3000" }, thinking: { type: "string", default: "max" }, tools: { type: "string" }, bounded: { type: "string" }, log: { type: "string" }, cwd: { type: "string" },
    "timeout-ms": { type: "string" },
    record: { type: "string" }, replay: { type: "string" }, help: { type: "boolean" },
  },
});
if (a.help || !a.instruction || !a.model || !(a.style || a.program)) { console.error(USAGE); process.exit(a.help ? 0 : 64); }

async function loadProgram(): Promise<Program> {
  if (a.style) {
    const s = dsl.styles[a.style];
    if (!s) throw new Error(`unknown style "${a.style}"`);
    return s;
  }
  const mod = await import(resolve(a.program!));
  if (typeof mod.program === "function") return mod.program(dsl);
  if (typeof mod.default === "function") return mod.default;
  throw new Error("program must export `default: Program` or `program(dsl): Program`");
}

const t0 = Date.now();
const logDir = a.log ? resolve(a.log) : undefined;
if (logDir) mkdirSync(logDir, { recursive: true });
const cwd = resolve(a.cwd ?? process.cwd());
const fuel = Number(a.fuel);
let window = a.window ? Number(a.window) : NaN; // default: the model's context window, once resolved
const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const thinking = a.thinking as (typeof THINKING)[number];
if (!THINKING.includes(thinking)) { console.error(`--thinking must be one of ${THINKING.join("|")}`); process.exit(64); }
const TOOLSETS: Record<string, Toolset> = { direct, "codemode-on": codemode({ mode: "on" }), "codemode-only": codemode({ mode: "only" }) };
const toolset = a.tools === undefined ? undefined : TOOLSETS[a.tools];
if (a.tools !== undefined && !toolset) { console.error(`--tools must be one of ${Object.keys(TOOLSETS).join("|")}`); process.exit(64); }
const boundLimit = a.bounded === undefined ? undefined : Number(a.bounded);
if (boundLimit !== undefined && !(boundLimit > 0)) { console.error("--bounded must be a positive number"); process.exit(64); }
const { add, stats } = tally();

function log(event: string, data: Record<string, unknown>, brief: string) {
  if (logDir) appendFileSync(`${logDir}/events.jsonl`, JSON.stringify({ t: Date.now() - t0, event, ...data }) + "\n");
  console.error(`[dslh] ${event} ${brief}`);
}

/** pi session transcript (<log>/session/*.jsonl): every committed message, plus each compaction's new context. */
let session: SessionManager | undefined;
function transcript(f: (s: SessionManager) => void) {
  try { if (session) f(session); } catch (e) { console.error(`[dslh] transcript: ${e}`); session = undefined; }
}

function onEvent(e: Event) {
  add(e);
  if (e.type === "llm") {
    const u = e.res.usage, r = e.res;
    log("llm", {
      model: r.model, ms: r.durationMs, stop: r.stopReason, in: u.input, out: u.output, cacheRead: u.cacheRead,
      cacheWrite: u.cacheWrite, cost: u.cost.total, calls: toolCalls(r).length, replayed: e.replayed,
      ...(r.errorMessage ? { error: r.errorMessage.slice(0, 300) } : {}),
    }, `in=${u.input} out=${u.output} calls=${toolCalls(r).length} ${r.durationMs ?? "?"}ms${e.replayed ? " (replayed)" : ""}`);
  } else if (e.type === "tool") {
    log("tool", { name: e.call.name, ms: e.res.durationMs, error: e.res.isError, replayed: e.replayed, ...(e.parent ? { parent: e.parent } : {}) },
      `${e.parent ? "  ↳ " : ""}${e.call.name}${e.res.isError ? " ERROR" : ""} ${e.res.durationMs ?? "?"}ms`);
  } else if (e.type === "script") {
    const chars = contentText(e.res.content).length;
    log("codemode", { id: e.call.id, error: e.res.isError, outputChars: chars, replayed: e.replayed }, `${e.res.isError ? "FAILED " : ""}output ${chars} chars`);
  } else if (e.type === "read") {
    log("read", { path: e.path, ok: e.res !== undefined, replayed: e.replayed }, e.path);
  } else if (e.type === "turn") {
    transcript((s) => { s.appendMessage(e.reply); for (const r of e.results) s.appendMessage(r); });
  } else if (e.type === "compaction") {
    const { messages, ...rest } = e;
    log("compaction", rest, `${e.name} (${e.phase}) ${e.before} -> ${e.after} tokens${e.error ? ` FAILED: ${e.error}` : ""}`);
    if (e.phase === "remember" && !e.error) transcript((s) => s.appendCustomEntry("dslh.compaction", { ...rest, messages }));
  } else if (e.type === "compaction-violation") {
    log("compaction-violation", { ...e }, `${e.name} ${e.kind}: ${e.before} -> ${e.after} tokens (trigger ${e.trigger ?? "-"}, margin ${e.margin})`);
  } else if (e.type === "bounded-fallback") {
    const { messages, type: _, ...rest } = e;
    log("bounded-fallback", rest, `${e.before} -> ${e.after} tokens (limit ${Math.round(e.limit)})${e.exceeded ? " EXCEEDED: pinned content is over the limit" : ""}`);
    if (e.phase === "remember") transcript((s) => s.appendCustomEntry("dslh.compaction", { ...rest, name: "bounded-fallback", messages }));
  }
}

const controller = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => controller.abort(new Error(`received ${sig}`)));

const record: IOLog = [];
const replay: IOLog | undefined = a.replay ? JSON.parse(readFileSync(a.replay, "utf8")) : undefined;
let result: Result | undefined, exit = "error", code = 1, error: string | undefined;
let io: ReturnType<typeof guard> | undefined;

try {
  const { models, model } = resolveModel(a.model!, () => endpointConfig(a as unknown as Record<string, string | undefined>));
  if (!a.window) window = model.contextWindow;
  const world = piWorld({
    models, model, cwd, thinking, timeoutMs: a["timeout-ms"] ? Number(a["timeout-ms"]) : undefined,
    onRetry: (attempt, max, delayMs, err) => log("retry", { attempt, max, delayMs, error: err.slice(0, 300) }, `${attempt}/${max} in ${delayMs}ms: ${err.slice(0, 120)}`),
  });
  io = guard(world, { fuel, record, replay, emit: onEvent });
  const main = await loadProgram();
  const task = readFileSync(a.instruction, "utf8");
  if (logDir) {
    session = SessionManager.create(cwd, `${logDir}/session`);
    transcript((s) => s.appendMessage(user(task) as Parameters<SessionManager["appendMessage"]>[0]));
  }
  log("start", { style: a.style ?? a.program, tools: a.tools ?? null, bounded: boundLimit ?? null, model: `${model.provider}/${model.id}`, window, fuel, thinking, cwd }, `${a.style ?? a.program} ${model.provider}/${model.id} window=${window} thinking=${thinking}${a.tools ? ` tools=${a.tools}` : ""}`);
  result = await main(task, {
    io, window, tools: toolset, signal: controller.signal,
    ...(boundLimit === undefined ? {} : { remember: (r: Rewrite) => dsl.bounded(r, { limit: boundLimit }) }),
  });
  exit = result.reason; code = 0;
} catch (e) {
  error = e instanceof Error ? e.message : String(e);
  if (e instanceof OutOfFuel) { exit = "out_of_fuel"; code = 2; }
  else if (controller.signal.aborted) { exit = "aborted"; code = 130; }
  log("error", { error }, error);
} finally {
  const summary = {
    style: a.style ?? a.program, tools: a.tools ?? null, bounded: boundLimit ?? null, model: a.model, window, thinking, exit, error, durationMs: Date.now() - t0,
    turns: result?.turns ?? null, fuelUsed: io ? fuel - io.fuelLeft() : 0,
    finalContextTokens: result ? tokens(result.messages) : null, peakContextTokens: stats.peakContextTokens,
    llmCalls: stats.llmCalls, toolCalls: stats.toolCalls, toolErrors: stats.toolErrors, fileReads: stats.fileReads,
    llmMs: stats.llmMs, toolMs: stats.toolMs, cost: stats.cost, tokens: stats.tokens,
    compactionCount: stats.compactions.length, compactions: stats.compactions, projections: stats.projections,
    contracts: stats.contracts,
    // codemode: outputChars entered the context; nestedResultChars stayed in the scripts
    codemode: { ...stats.codemode, outputToNestedRatio: stats.codemode.nestedResultChars ? +(stats.codemode.outputChars / stats.codemode.nestedResultChars).toFixed(4) : null },
  };
  if (logDir) writeFileSync(`${logDir}/summary.json`, JSON.stringify(summary, null, 2));
  if (a.record) writeFileSync(a.record, JSON.stringify(record));
  console.error(`[dslh] exit=${exit} turns=${summary.turns} llm=${stats.llmCalls} tools=${stats.toolCalls} compactions=${stats.compactions.length} violations=${stats.contracts.violations["no-shrink"]}/${stats.contracts.violations.thrash}(no-shrink/thrash)${stats.contracts.boundedFallbacks ? ` fallbacks=${stats.contracts.boundedFallbacks}` : ""}${stats.codemode.scripts ? ` scripts=${stats.codemode.scripts} nested=${stats.codemode.nestedCalls}` : ""}`);
  process.exit(code);
}
