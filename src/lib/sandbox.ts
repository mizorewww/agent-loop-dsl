/**
 * Where the codemode sandbox's QuickJS wasm and worker come from. Run from source, pi-codemode finds both next to
 * its package. In a `bun build --compile` binary neither is on disk, so (per pi-codemode's README, "Bundled Node and
 * Bun hosts") the wasm is embedded as a file and the worker is built as a second entrypoint, `src/codemode-worker.ts`.
 */
import { CodemodeSandbox, loadQuickJSWasm, type CodemodeTool } from "@earendil-works/pi-codemode";
import quickjsWasm from "quickjs-wasi/quickjs.wasm" with { type: "file" };

const compiled = /\$bunfs|~BUN|%7EBUN/.test(import.meta.url);

/** pi's heap limit for scripts (pi-coding-agent extensions/codemode/execute.ts, CODEMODE_MEMORY_LIMIT_BYTES). */
const MEMORY_LIMIT_BYTES = 256 * 1024 * 1024;

export function createSandbox(tools: CodemodeTool[], timeoutMs: number): CodemodeSandbox {
  return new CodemodeSandbox({
    tools, timeoutMs, memoryLimitBytes: MEMORY_LIMIT_BYTES,
    wasm: loadQuickJSWasm(quickjsWasm),
    ...(compiled ? { workerUrl: "./src/codemode-worker.ts" } : {}),
  });
}
