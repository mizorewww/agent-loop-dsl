/**
 * The world, built from pi-sdk:
 *   - models + auth:  pi-ai's built-in catalog (`builtinModels`), plus an "ollama" provider (`createProvider`,
 *                     openai-completions, `envApiKeyAuth`) for Ollama's OpenAI-compatible endpoint
 *   - model calls:    `Models.completeSimple`, retried by `retryAssistantCall`; a context overflow is returned, not
 *                     retried (the loop compacts); cost from `calculateCost`
 *   - tools:          pi-coding-agent `createCodingTools` (read/bash/edit/write), run by pi-agent-core `runToolCall`
 *   - readFile:       pi's read tool, called directly (not as a model tool call)
 */
import { runToolCall, type AgentTool } from "@earendil-works/pi-agent-core";
import {
  calculateCost, contentText, createProvider, envApiKeyAuth, isContextOverflow, retryAssistantCall,
  type Api, type Model, type Models, type ModelThinkingLevel, type MutableModels, type RetryCallbacks, type RetryPolicy,
  type ToolResultMessage,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { convertToLlm, createCodingTools, createReadTool } from "@earendil-works/pi-coding-agent";
import type { LLMOptions, ToolResult, World } from "./core/types";

/** Env vars for the OpenAI-compatible endpoint, in order; the OLLAMA_* names are kept as fallbacks for older setups. */
export const API_KEY_ENV = ["OPENAI_API_KEY", "OLLAMA_API_KEY"];
export const BASE_URL_ENV = ["OPENAI_BASE_URL", "OLLAMA_BASE_URL"];
export const DEFAULT_BASE_URL = "https://ollama.com/v1";

/** The endpoint: an explicit --base-url, else the first set BASE_URL_ENV var, else DEFAULT_BASE_URL. */
export const baseUrlFrom = (flag: string | undefined, env: Record<string, string | undefined> = process.env) =>
  flag ?? BASE_URL_ENV.map((k) => env[k]).find((v) => v) ?? DEFAULT_BASE_URL;

export const DEFAULT_RETRY: RetryPolicy = { enabled: true, maxRetries: 4, baseDelayMs: 2000 };

/**
 * "provider/id" from pi's catalog (key from the provider's usual env var), or a bare id / "ollama/<id>" on the
 * OpenAI-compatible endpoint at `baseUrl` (key from OPENAI_API_KEY, else the older OLLAMA_API_KEY).
 */
export function resolveModel(spec: string, o: { baseUrl: string; contextWindow?: number; maxTokens?: number }): { models: MutableModels; model: Model<Api> } {
  const models = builtinModels();
  const slash = spec.indexOf("/");
  if (slash > 0 && spec.slice(0, slash) !== "ollama") {
    const model = models.getModel(spec.slice(0, slash), spec.slice(slash + 1));
    if (!model) throw new Error(`unknown model "${spec}" (use provider/id from pi's catalog, or an Ollama model id)`);
    return { models, model };
  }
  const id = slash > 0 ? spec.slice(slash + 1) : spec;
  const model: Model<"openai-completions"> = {
    // Reasoning model: `reasoning` effort is sent as `reasoning_effort`. The map makes pi keep "xhigh"/"max" as they
    // are instead of clamping them to "high" (FrontierHarness runs with effort max and 131072 output tokens).
    id, name: id, api: "openai-completions", provider: "ollama", baseUrl: o.baseUrl, input: ["text"], reasoning: true,
    thinkingLevelMap: { xhigh: "xhigh", max: "max" },
    contextWindow: o.contextWindow ?? 1_048_576, maxTokens: o.maxTokens ?? 131_072,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  models.setProvider(createProvider({
    id: "ollama", name: "Ollama", baseUrl: o.baseUrl, models: [model], api: openAICompletionsApi(),
    auth: { apiKey: envApiKeyAuth("OpenAI-compatible API key", API_KEY_ENV) },
  }));
  return { models, model };
}

export interface PiWorldOptions {
  models: Models; model: Model<Api>; cwd: string;
  retry?: RetryPolicy; onRetry?: RetryCallbacks["onRetryScheduled"];
  /** Per-request HTTP timeout. */
  timeoutMs?: number;
  /** Thinking level for every model call (agent turns and compaction/summary calls alike); overrides the request's.
   *  "off" sends no reasoning effort. Undefined keeps the request's own `options.reasoning`. */
  thinking?: ModelThinkingLevel;
}

/** Request options with the world's thinking level applied. */
export function withThinking(options: LLMOptions | undefined, thinking: ModelThinkingLevel | undefined): LLMOptions {
  if (thinking === undefined) return { ...options };
  return { ...options, reasoning: thinking === "off" ? undefined : thinking };
}

export function piWorld(o: PiWorldOptions): World {
  const tools = createCodingTools(o.cwd) as AgentTool<any>[];
  const reader = createReadTool(o.cwd);

  return {
    model: o.model,
    tools,
    ...(o.thinking === undefined ? {} : { thinking: o.thinking }),

    async llm(req, signal) {
      const context = { systemPrompt: req.system, messages: convertToLlm(req.messages), tools: req.tools };
      const reply = await retryAssistantCall(
        () => o.models.completeSimple(o.model, context, { ...withThinking(req.options, o.thinking), signal, timeoutMs: o.timeoutMs, maxRetries: 0 }),
        o.retry ?? DEFAULT_RETRY, signal, { onRetryScheduled: o.onRetry });
      if (reply.stopReason === "aborted") throw signal?.reason ?? new Error("model call aborted");
      if (reply.stopReason === "error" && !isContextOverflow(reply, o.model.contextWindow)) throw new Error(`model error: ${reply.errorMessage}`);
      if (!reply.usage.cost.total) reply.usage.cost = calculateCost(o.model, reply.usage);
      return reply;
    },

    async tool(call, ctx, signal) {
      const r = await runToolCall(call, { tools, assistantMessage: ctx.assistant, context: { messages: ctx.messages, tools }, signal });
      return {
        role: "toolResult", toolCallId: call.id, toolName: call.name, content: r.result.content ?? [],
        details: r.result.details, usage: r.result.usage, isError: r.isError,
        ...(r.durationMs === undefined ? {} : { durationMs: r.durationMs }), timestamp: Date.now(),
        // scripts receive structured output (bash: { output, exit_code, … }); direct calls do not need it in history
        ...(ctx.parent && r.result.structuredContent !== undefined ? { structuredContent: r.result.structuredContent } : {}),
      } as ToolResult;
    },

    async readFile(path, signal) {
      try {
        const r = await reader.execute("dslh-read", { path }, signal);
        return r.isError ? undefined : contentText(r.content);
      } catch {
        return undefined;
      }
    },
  };
}
