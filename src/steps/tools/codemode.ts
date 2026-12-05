/**
 * pi's code mode as a tool exposure: the model writes a JavaScript script that calls the world's tools inside a
 * QuickJS sandbox (pi-codemode). Only the script's output becomes the tool result; nested results never enter the
 * context. Every nested call goes through `io.tool` (fuel, record/replay, events), and the whole script is one
 * `io.script` step, so a replay returns exactly the result the model saw.
 *
 * pi-coding-agent's own codemode tool (extensions/codemode/tool.ts + execute.ts) is not exported, and its executor
 * resolves the wasm and worker from pi's own build layout, so the parts used here are replicated from it (marked
 * "pi:"), on top of what pi-codemode exports: CodemodeSandbox, renderToolSample, parseCodemodeSource.
 */
import {
  parseCodemodeSource, renderToolSample, toCodemodeIdentifier, type CodemodeOutputItem, type CodemodeSandbox, type CodemodeTool,
} from "@earendil-works/pi-codemode";
import { contentText, type JsonObject } from "@earendil-works/pi-ai";
import { OutOfFuel } from "../../core/run";
import type { AssistantMessage, Ctx, ToolCall, ToolInfo, ToolResult, ToolResultMessage, Toolset } from "../../core/types";
import { createSandbox } from "../../lib/sandbox";
import { declaration } from "./direct";

export const CODEMODE = "codemode";

// pi: tool.ts DESCRIPTION_INTRO and describeGlobals(), minus image(), store/load, tool search and `models`.
const INTRO = `Run JavaScript that calls other tools. The input is raw JavaScript (not JSON, no code fence), run as an async function body in a QuickJS sandbox: top-level \`await\` and \`return\` work. No Node, file system, network, or timers.
- \`await tools.<name>({ ...args })\` resolves to a string, or an object if the tool's declaration says so, and rejects with an Error on failure. A tool whose declaration returns an object resolves on failure too when it returned that object; check its fields. Calls still running when the script ends are cancelled.
- Only the script's output reaches you, not the results of the calls it makes: filter, summarize and combine them in the script.
- Optional first line: \`// @options: {"max_output_tokens": 10000, "timeout_ms": 60000}\``;
const GLOBALS = `Globals:
- \`text(value)\`, \`console.log(...)\`, and top-level \`return\` add output; \`exit()\` ends the script. With several text items, each starts with a \`==> text N/M <==\` line, and \`console\` lines follow the other output in one \`<console_output>\` block.
- \`ALL_TOOLS\` lists every callable tool as \`{ name, description }\`.`;
const DEFAULT_MAX_OUTPUT_TOKENS = 10_000; // pi: execute.ts
const MAX_TIMEOUT_MS = 10 * 60_000;        // pi sets none; a bound (also on `timeout_ms`) keeps a stuck script from holding the run
const CHARS_PER_TOKEN = 4;

/** pi: tool.ts toCodemodeDeclaration (no guidelines): tools without an output schema resolve to their text. */
const toDeclaration = (t: ToolInfo) =>
  ({ name: t.name, description: t.description, inputSchema: t.parameters, outputSchema: t.outputSchema ?? { type: "string" } }) as CodemodeTool;

/** pi: tool.ts createCodemodeDescription, every tool listed (no namespaces or inline budget for four tools). */
function describe(world: readonly ToolInfo[]): string {
  const sections = world.map((t) => `### \`${toCodemodeIdentifier(t.name)}\`\n${renderToolSample(toDeclaration(t)).trim()}`);
  return [INTRO, GLOBALS, ["Nested tools:", ...sections].join("\n\n")].join("\n\n");
}

const codemodeTool = (world: readonly ToolInfo[]) => ({
  name: CODEMODE, description: describe(world),
  parameters: { type: "object", properties: { code: { type: "string", description: "Raw JavaScript source." } }, required: ["code"] },
});

/** pi: execute.ts toScriptValue: structuredContent for tools with an output schema, else text; errors reject. */
function toScriptValue(t: ToolInfo, res: ToolResult): unknown {
  if (t.outputSchema && res.structuredContent !== undefined) return res.structuredContent;
  const text = contentText(res.content);
  if (res.isError) throw new Error(text || `Tool "${t.name}" failed`);
  return text;
}

/** pi: execute.ts formatOutput + joinAdjacentText (text only). */
function formatOutput(output: CodemodeOutputItem[]): string {
  const texts = output.flatMap((i) => (i.type === "text" && !i.console ? [i.text] : []));
  const consoleLines = output.flatMap((i) => (i.type === "text" && i.console ? [i.text] : []));
  const parts = texts.map((t, k) => (texts.length > 1 ? `==> text ${k + 1}/${texts.length} <==\n${t}` : t));
  if (consoleLines.length) parts.push(`<console_output>\n${consoleLines.join("\n")}\n</console_output>`);
  return parts.join("\n");
}

/** pi: execute.ts truncateOutput, keeping the start and end (pi also writes the full text to a temp file). */
function truncate(text: string, maxTokens: number): string {
  const budget = maxTokens * CHARS_PER_TOKEN;
  if (text.length <= budget) return text;
  const head = Math.floor(budget / 2), tail = budget - head;
  return `Warning: truncated output (original token count: ${Math.ceil(text.length / CHARS_PER_TOKEN)})\nTotal output lines: ${text.split("\n").length}\n\n${text.slice(0, head)}…${Math.ceil((text.length - budget) / CHARS_PER_TOKEN)} tokens truncated…${tail > 0 ? text.slice(-tail) : ""}`;
}

const result = (call: ToolCall, ok: boolean, body: string, reply: AssistantMessage): ToolResultMessage => ({
  role: "toolResult", toolCallId: call.id, toolName: call.name, isError: !ok, timestamp: reply.timestamp,
  // pi's header without its "Wall time" line, so a re-run renders the same text
  content: [{ type: "text", text: `${ok ? "Script completed" : "Script failed"}\nOutput:\n${body}` }],
});

const FAILURE = { timeout: "timed out", aborted: "aborted", sandbox: "sandbox failed" } as const;

/**
 * Run one script: nested calls become io.tool calls with ids `<codemode call id>/<n>`. Lifecycle:
 * - Out of fuel in a nested call stops the VM at once (a script must not catch the fuel limit and keep calling).
 * - The script returns only after every nested call it started has settled, so no io call outlives its script
 *   (the log entry and event of a call cancelled by the script's end come before the script's own).
 */
async function runScript(call: ToolCall, reply: AssistantMessage, ctx: Ctx): Promise<ToolResultMessage> {
  let parsed;
  try { parsed = parseCodemodeSource(String(call.arguments.code ?? "")); }
  catch (e) { return result(call, false, `Script error:\n${e instanceof Error ? e.message : String(e)}\n\nThe script did not start.`, reply); }

  let n = 0, fatal: unknown, sandbox: CodemodeSandbox | undefined;
  const inflight: Promise<unknown>[] = [];
  const tc = { assistant: reply, messages: [...(ctx.context ?? []), reply], parent: call.id };
  const tools: CodemodeTool[] = ctx.io.tools.map((t) => {
    const decl = toDeclaration(t);
    return {
      ...decl, description: renderToolSample(decl),
      async execute(args, { signal }) {
        if (fatal) throw fatal;
        const nested: ToolCall = { type: "toolCall", id: `${call.id}/${++n}`, name: t.name, arguments: (args ?? {}) as JsonObject };
        const p = ctx.io.tool(nested, tc, signal);
        inflight.push(p.catch(() => undefined));
        try {
          return toScriptValue(t, await p);
        } catch (e) {
          if (e instanceof OutOfFuel) { fatal ??= e; void sandbox?.close(); }
          throw e;
        }
      },
    };
  });

  sandbox = createSandbox(tools, Math.min(parsed.options.timeoutMs ?? MAX_TIMEOUT_MS, MAX_TIMEOUT_MS));
  let r;
  try {
    r = await sandbox.execute(parsed.code, { signal: ctx.signal });
  } finally {
    await sandbox.close();
    await Promise.all(inflight);
  }
  if (fatal) throw fatal;
  if (ctx.signal?.aborted) throw ctx.signal.reason ?? new Error("script aborted");

  const output = [...r.output];
  if (r.ok && r.value !== undefined) output.push({ type: "text", text: typeof r.value === "string" ? r.value : JSON.stringify(r.value) });
  let body = formatOutput(output);
  if (!r.ok) {
    const e = r.error;
    const head = e.kind === "script" ? (e.stack ?? `${e.name ?? "Error"}: ${e.message}`) : `Script ${FAILURE[e.kind]}: ${e.message}`;
    const calls = r.calls.length ? `Tool calls made before the failure (they are not undone): ${r.calls.map((c) => `${c.name} (${c.status})`).join(", ")}` : "No tool calls were made.";
    body += `${body ? "\n" : ""}Script error:\n${head}\n\n${calls}`;
  }
  return result(call, r.ok, truncate(body, parsed.options.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS), reply);
}

/**
 * pi's two codemode modes:
 * - "on": the world's tools stay declared and `codemode` is added (pi lists only non-direct tools in its description;
 *   here it lists all of them, so the model knows what scripts can call).
 * - "only": `codemode` is the only declaration; the world's tools are callable from scripts only.
 */
export const codemode = ({ mode = "only" }: { mode?: "on" | "only" } = {}): Toolset => ({
  name: `codemode-${mode}`,
  declare: (world) => (mode === "only" ? [codemodeTool(world)] : [...world.map(declaration), codemodeTool(world)]),
  // pi: tool.ts codemodeToolSystemPromptContribution, plus (mode "only") where the tools went
  guidelines: [
    "Use codemode to batch independent tool calls (Promise.allSettled), chain them, or filter large output, instead of many separate calls.",
    ...(mode === "only" ? ["In this session the other tools are not called directly: call them from a codemode script as `await tools.<name>({ ... })`."] : []),
  ].join("\n"),
  local: { [CODEMODE]: (call, reply, ctx) => ctx.io.script(call, () => runScript(call, reply, ctx)) },
});
