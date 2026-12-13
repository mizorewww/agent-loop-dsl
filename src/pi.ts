/**
 * The world, built from pi-sdk:
 *   - models + auth:  pi-ai's built-in catalog (`builtinModels`), plus an "openai-compatible" provider
 *                     (`createProvider`, openai-completions, `envApiKeyAuth`) for a configured endpoint model
 *   - model calls:    `Models.completeSimple`, retried by `retryAssistantCall`; a context overflow is returned, not
 *                     retried (the loop compacts); cost from `calculateCost`
 *   - tools:          pi-coding-agent `createCodingTools` (read/bash/edit/write), run by pi-agent-core `runToolCall`
 *   - readFile:       pi's read tool, called directly (not as a model tool call)
 */
import { runToolCall, type AgentTool } from "@earendil-works/pi-agent-core";
import {
  calculateCost, contentText, createProvider, envApiKeyAuth, isContextOverflow, retryAssistantCall,
  type Api, type AssistantMessage, type Model, type Models, type ModelThinkingLevel, type MutableModels, type ThinkingLevelMap, type RetryCallbacks, type RetryPolicy,
  type ToolResultMessage,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { convertToLlm, createCodingTools, createReadTool } from "@earendil-works/pi-coding-agent";
import type { LLMOptions, ToolResult, World } from "./core/types";

export const DEFAULT_RETRY: RetryPolicy = { enabled: true, maxRetries: 4, baseDelayMs: 2000 };

/**
 * A model on an OpenAI-compatible endpoint (chat completions), described by configuration rather than a catalog:
 * the fields of pi's `Model` that the endpoint cannot tell us.
 */
export interface EndpointConfig {
  baseUrl: string;
  contextWindow: number;
  maxTokens: number;
  /** Whether the model reasons; pi then sends `--thinking` as `reasoning_effort`. */
  reasoning: boolean;
  /** pi's `thinkingLevelMap`: how levels go on the wire. Unset: OpenAI's levels (minimal…high), so xhigh and max are
   *  clamped to high; endpoints that accept more say so, e.g. `xhigh=xhigh,max=max`. */
  thinkingLevelMap?: ThinkingLevelMap;
  /** USD per 1M tokens (pi's `ModelCost`), for `calculateCost`. */
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

/** Each setting: CLI flag (without --) and env var. The flag wins. */
export const ENDPOINT_SETTINGS = {
  baseUrl: ["base-url", "OPENAI_BASE_URL"],
  contextWindow: ["context-window", "DSLH_MODEL_CONTEXT_WINDOW"],
  maxTokens: ["max-tokens", "DSLH_MODEL_MAX_TOKENS"],
  reasoning: ["reasoning", "DSLH_MODEL_REASONING"],
  thinkingLevels: ["thinking-levels", "DSLH_MODEL_THINKING_LEVELS"],
  priceInput: ["price-input", "DSLH_MODEL_PRICE_INPUT"],
  priceCachedInput: ["price-cached-input", "DSLH_MODEL_PRICE_CACHED_INPUT"],
  priceOutput: ["price-output", "DSLH_MODEL_PRICE_OUTPUT"],
} as const;
export const API_KEY_ENV = "OPENAI_API_KEY";

type Source = Record<string, string | undefined>;

/**
 * The endpoint model's configuration from flags and env. Required: base URL, context window, max output tokens (there
 * is no sensible default for another model's limits). Optional: reasoning (default off), thinking-level map (default:
 * OpenAI's levels), prices (default 0).
 */
export function endpointConfig(flags: Source, env: Source = process.env): EndpointConfig {
  const get = (k: keyof typeof ENDPOINT_SETTINGS) => {
    const [flag, name] = ENDPOINT_SETTINGS[k];
    const v = flags[flag] ?? env[name];
    return v === undefined || v === "" ? undefined : v;
  };
  const missing = (["baseUrl", "contextWindow", "maxTokens"] as const).filter((k) => get(k) === undefined)
    .map((k) => `--${ENDPOINT_SETTINGS[k][0]} or ${ENDPOINT_SETTINGS[k][1]}`);
  if (missing.length) throw new Error(`an OpenAI-compatible endpoint model needs: ${missing.join(", ")} (see .env.example)`);
  const num = (k: keyof typeof ENDPOINT_SETTINGS, fallback?: number) => {
    const v = get(k);
    if (v === undefined) return fallback!;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${ENDPOINT_SETTINGS[k][1]} must be a non-negative number, got "${v}"`);
    return n;
  };
  const reasoning = get("reasoning");
  if (reasoning !== undefined && !/^(on|off|true|false|1|0)$/.test(reasoning)) throw new Error(`${ENDPOINT_SETTINGS.reasoning[1]} must be on or off`);
  const levels = get("thinkingLevels");
  return {
    baseUrl: get("baseUrl")!, contextWindow: num("contextWindow"), maxTokens: num("maxTokens"),
    reasoning: reasoning !== undefined && /^(on|true|1)$/.test(reasoning),
    ...(levels ? { thinkingLevelMap: parseLevels(levels) } : {}),
    cost: { input: num("priceInput", 0), cacheRead: num("priceCachedInput", 0), output: num("priceOutput", 0), cacheWrite: 0 },
  };
}

/** "xhigh=xhigh,max=max,minimal=" → { xhigh: "xhigh", max: "max", minimal: null } (empty = unsupported). */
export function parseLevels(text: string): ThinkingLevelMap {
  const map: Record<string, string | null> = {};
  for (const part of text.split(",").map((p) => p.trim()).filter(Boolean)) {
    const [level, value] = part.split("=").map((x) => x.trim());
    if (!level || value === undefined) throw new Error(`thinking levels: expected level=value, got "${part}"`);
    map[level] = value === "" ? null : value;
  }
  return map as ThinkingLevelMap;
}

/**
 * "provider/id" from pi's catalog (key from the provider's usual env var); any other spec is a model id on the
 * OpenAI-compatible endpoint described by `endpoint()` (key from OPENAI_API_KEY), which is only read in that case.
 */
export function resolveModel(spec: string, endpoint: () => EndpointConfig): { models: MutableModels; model: Model<Api> } {
  const models = builtinModels();
  const slash = spec.indexOf("/");
  const catalog = slash > 0 ? models.getModel(spec.slice(0, slash), spec.slice(slash + 1)) : undefined;
  if (catalog) return { models, model: catalog };
  const c = endpoint();
  const model: Model<"openai-completions"> = {
    id: spec, name: spec, api: "openai-completions", provider: "openai-compatible", baseUrl: c.baseUrl, input: ["text"],
    reasoning: c.reasoning, ...(c.thinkingLevelMap ? { thinkingLevelMap: c.thinkingLevelMap } : {}),
    contextWindow: c.contextWindow, maxTokens: c.maxTokens, cost: c.cost,
  };
  models.setProvider(createProvider({
    id: "openai-compatible", name: "OpenAI-compatible endpoint", baseUrl: c.baseUrl, models: [model], api: openAICompletionsApi(),
    auth: { apiKey: envApiKeyAuth("OpenAI-compatible API key", [API_KEY_ENV]) },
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
  const isOverflow = (reply: AssistantMessage) => isContextOverflow(reply, o.model.contextWindow);

  return {
    model: o.model,
    tools,
    ...(o.thinking === undefined ? {} : { thinking: o.thinking }),
    isOverflow,

    async llm(req, signal) {
      const context = { systemPrompt: req.system, messages: convertToLlm(req.messages), tools: req.tools };
      const reply = await retryAssistantCall(
        () => o.models.completeSimple(o.model, context, { ...withThinking(req.options, o.thinking), signal, timeoutMs: o.timeoutMs, maxRetries: 0 }),
        o.retry ?? DEFAULT_RETRY, signal, { onRetryScheduled: o.onRetry });
      if (reply.stopReason === "aborted") throw signal?.reason ?? new Error("model call aborted");
      if (reply.stopReason === "error" && !isOverflow(reply)) throw new Error(`model error: ${reply.errorMessage}`);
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
