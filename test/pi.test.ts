/** The OpenAI-compatible endpoint model and the --thinking level: what reaches the wire (no network: payloads are captured). */
import { describe, expect, test } from "bun:test";
import { clampThinkingLevel, type AssistantMessage, type Models } from "@earendil-works/pi-ai";
import { endpointConfig, piWorld, resolveModel, withThinking, type EndpointConfig } from "../src/pi";
import { user } from "../src/lib/msg";

const DEAD = "http://127.0.0.1:9/v1"; // nothing listens; the request fails after the payload is built
const cfg = (extra: Partial<EndpointConfig> = {}) => (): EndpointConfig => ({
  baseUrl: DEAD, contextWindow: 200_000, maxTokens: 64_000, reasoning: true,
  thinkingLevelMap: { xhigh: "xhigh", max: "max" }, cost: { input: 0.3, cacheRead: 0.006, output: 1.2, cacheWrite: 0 }, ...extra,
});

/** Build the real openai-completions payload for one request, then let the request fail. */
async function payloadFor(reasoning: string | undefined, history: unknown[] = []) {
  process.env.OPENAI_API_KEY ??= "test-key";
  const { models, model } = resolveModel("some-model:1", cfg());
  let payload: any;
  await models.completeSimple(model, { messages: [...history, user("hi")] as any }, {
    reasoning: reasoning as any, maxRetries: 0, timeoutMs: 2000,
    onPayload: (p: unknown) => { payload = p; return undefined; },
  } as any);
  return payload;
}

describe("endpoint model", () => {
  test("takes its limits, reasoning, level map and prices from the config", () => {
    const { model } = resolveModel("some-model:1", cfg());
    expect(model).toMatchObject({ provider: "openai-compatible", api: "openai-completions", baseUrl: DEAD, contextWindow: 200_000, maxTokens: 64_000, reasoning: true });
    expect(model.cost).toMatchObject({ input: 0.3, cacheRead: 0.006, output: 1.2 });
    expect(clampThinkingLevel(model, "max")).toBe("max");
    const plain = resolveModel("m", cfg({ thinkingLevelMap: undefined })).model;
    expect(clampThinkingLevel(plain, "max")).toBe("high"); // OpenAI's levels by default
    expect(clampThinkingLevel(resolveModel("m", cfg({ reasoning: false })).model, "max")).toBe("off");
  });

  test("a pi catalog provider/id resolves without reading the endpoint config", () => {
    const { model } = resolveModel("anthropic/claude-fable-5", () => { throw new Error("endpoint read"); });
    expect(model.provider).toBe("anthropic");
  });

  test("reasoning max goes out as reasoning_effort: max; no level sends no effort", async () => {
    expect((await payloadFor("max")).reasoning_effort).toBe("max");
    expect((await payloadFor("high")).reasoning_effort).toBe("high");
    expect((await payloadFor(undefined)).reasoning_effort).toBeUndefined();
  });

  test("an assistant thinking block in history converts without error", async () => {
    const prior: AssistantMessage = {
      role: "assistant", api: "openai-completions", provider: "openai-compatible", model: "some-model:1",
      content: [{ type: "thinking", thinking: "let me think", thinkingSignature: "reasoning" }, { type: "text", text: "ok" }],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop", timestamp: 0,
    };
    const p = await payloadFor("max", [user("q"), prior]);
    expect(p.reasoning_effort).toBe("max");
    expect(p.messages.some((m: any) => m.role === "assistant")).toBe(true);
  });
});

describe("piWorld thinking", () => {
  function capture(thinking?: any) {
    const seen: any[] = [];
    const { model } = resolveModel("some-model:1", cfg());
    const reply: AssistantMessage = {
      role: "assistant", api: "openai-completions", provider: "openai-compatible", model: model.id, content: [{ type: "text", text: "x" }],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop", timestamp: 0,
    };
    const models = { completeSimple: async (_m: unknown, _c: unknown, o: unknown) => { seen.push(o); return reply; } } as unknown as Models;
    return { world: piWorld({ models, model, cwd: "/tmp", thinking }), seen };
  }

  test("applies to agent turns and to summary calls, overriding the request", async () => {
    const { world, seen } = capture("max");
    await world.llm({ system: "s", messages: [user("turn")], tools: [...world.tools] });
    await world.llm({ messages: [user("summarize")], options: { cacheRetention: "none" } });
    await world.llm({ messages: [user("pi compact")], options: { reasoning: "low" } });
    expect(seen.map((o) => o.reasoning)).toEqual(["max", "max", "max"]);
    expect(seen[1].cacheRetention).toBe("none");
  });

  test("off sends no effort; unset keeps the request's own", () => {
    expect(withThinking({ reasoning: "low" }, "off").reasoning).toBeUndefined();
    expect(withThinking({ reasoning: "low" }, undefined).reasoning).toBe("low");
  });
});

describe("endpoint configuration (flags and env)", () => {
  const env = { OPENAI_BASE_URL: "http://e/v1", DSLH_MODEL_CONTEXT_WINDOW: "100000", DSLH_MODEL_MAX_TOKENS: "8000" };

  test("missing endpoint settings are a clear error naming the flag and env var", () => {
    expect(() => endpointConfig({}, {})).toThrow("--base-url or OPENAI_BASE_URL, --context-window or DSLH_MODEL_CONTEXT_WINDOW, --max-tokens or DSLH_MODEL_MAX_TOKENS");
    expect(() => endpointConfig({}, { ...env, OPENAI_BASE_URL: "" })).toThrow("OPENAI_BASE_URL");
  });

  test("env gives the settings, flags override; defaults: reasoning off, OpenAI levels, prices 0", () => {
    expect(endpointConfig({}, env)).toEqual({ baseUrl: "http://e/v1", contextWindow: 100_000, maxTokens: 8_000, reasoning: false,
      cost: { input: 0, cacheRead: 0, output: 0, cacheWrite: 0 } });
    const c = endpointConfig({ "base-url": "http://flag/v1", reasoning: "on", "price-output": "2" },
      { ...env, DSLH_MODEL_THINKING_LEVELS: "xhigh=xhigh,max=max,minimal=", DSLH_MODEL_PRICE_INPUT: "0.5", DSLH_MODEL_PRICE_CACHED_INPUT: "0.05" });
    expect(c).toMatchObject({ baseUrl: "http://flag/v1", reasoning: true, thinkingLevelMap: { xhigh: "xhigh", max: "max", minimal: null },
      cost: { input: 0.5, cacheRead: 0.05, output: 2 } });
    expect(() => endpointConfig({ reasoning: "maybe" }, env)).toThrow("on or off");
    expect(() => endpointConfig({}, { ...env, DSLH_MODEL_MAX_TOKENS: "lots" })).toThrow("non-negative number");
  });

  test("the API key comes from OPENAI_API_KEY", async () => {
    const seen: string[] = [];
    const server = Bun.serve({ port: 0, fetch(req) { seen.push(req.headers.get("authorization") ?? ""); return new Response("no", { status: 400 }); } });
    const saved = process.env.OPENAI_API_KEY;
    try {
      process.env.OPENAI_API_KEY = "the-key";
      const { models, model } = resolveModel("m", cfg({ baseUrl: `http://127.0.0.1:${server.port}/v1` }));
      await models.completeSimple(model, { messages: [user("hi")] as any }, { maxRetries: 0, timeoutMs: 2000 } as any);
    } finally {
      if (saved === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved;
      server.stop(true);
    }
    expect(seen).toEqual(["Bearer the-key"]);
  });
});
