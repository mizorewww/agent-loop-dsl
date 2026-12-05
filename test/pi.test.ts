/** The Ollama model and the --thinking level: what reaches the wire (no network: payloads are captured). */
import { describe, expect, test } from "bun:test";
import { clampThinkingLevel, type AssistantMessage, type Models } from "@earendil-works/pi-ai";
import { baseUrlFrom, piWorld, resolveModel, withThinking } from "../src/pi";
import { user } from "../src/lib/msg";

const DEAD = "http://127.0.0.1:9/v1"; // nothing listens; the request fails after the payload is built

/** Build the real openai-completions payload for one request, then let the request fail. */
async function payloadFor(reasoning: string | undefined, history: unknown[] = []) {
  process.env.OPENAI_API_KEY ??= "test-key";
  const { models, model } = resolveModel("deepseek-v4.1-flash:1017", { baseUrl: DEAD });
  let payload: any;
  await models.completeSimple(model, { messages: [...history, user("hi")] as any }, {
    reasoning: reasoning as any, maxRetries: 0, timeoutMs: 2000,
    onPayload: (p: unknown) => { payload = p; return undefined; },
  } as any);
  return payload;
}

describe("ollama model", () => {
  test("is a reasoning model with 131072 output tokens, and max is not clamped", () => {
    const { model } = resolveModel("deepseek-v4.1-flash:1017", { baseUrl: DEAD });
    expect(model.reasoning).toBe(true);
    expect(model.maxTokens).toBe(131_072);
    expect(clampThinkingLevel(model, "max")).toBe("max");
    expect(clampThinkingLevel(model, "xhigh")).toBe("xhigh");
  });

  test("reasoning max goes out as reasoning_effort: max; no level sends no effort", async () => {
    expect((await payloadFor("max")).reasoning_effort).toBe("max");
    expect((await payloadFor("high")).reasoning_effort).toBe("high");
    expect((await payloadFor(undefined)).reasoning_effort).toBeUndefined();
  });

  test("an assistant thinking block in history converts without error", async () => {
    const prior: AssistantMessage = {
      role: "assistant", api: "openai-completions", provider: "ollama", model: "deepseek-v4.1-flash:1017",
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
    const { model } = resolveModel("deepseek-v4.1-flash:1017", { baseUrl: DEAD });
    const reply: AssistantMessage = {
      role: "assistant", api: "openai-completions", provider: "ollama", model: model.id, content: [{ type: "text", text: "x" }],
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

describe("OpenAI-compatible endpoint env vars", () => {
  test("base URL: --base-url, then OPENAI_BASE_URL, then OLLAMA_BASE_URL, then ollama.com", () => {
    expect(baseUrlFrom("http://flag/v1", { OPENAI_BASE_URL: "http://o/v1" })).toBe("http://flag/v1");
    expect(baseUrlFrom(undefined, { OPENAI_BASE_URL: "http://o/v1", OLLAMA_BASE_URL: "http://l/v1" })).toBe("http://o/v1");
    expect(baseUrlFrom(undefined, { OLLAMA_BASE_URL: "http://l/v1" })).toBe("http://l/v1");
    expect(baseUrlFrom(undefined, {})).toBe("https://ollama.com/v1");
  });

  test("API key: OPENAI_API_KEY first, OLLAMA_API_KEY as fallback", async () => {
    const seen: string[] = [];
    const server = Bun.serve({ port: 0, fetch(req) { seen.push(req.headers.get("authorization") ?? ""); return new Response("no", { status: 400 }); } });
    const saved = { o: process.env.OPENAI_API_KEY, l: process.env.OLLAMA_API_KEY };
    const ask = async () => {
      const { models, model } = resolveModel("m", { baseUrl: `http://127.0.0.1:${server.port}/v1` });
      await models.completeSimple(model, { messages: [user("hi")] as any }, { maxRetries: 0, timeoutMs: 2000 } as any);
    };
    try {
      process.env.OPENAI_API_KEY = "openai-key"; process.env.OLLAMA_API_KEY = "ollama-key";
      await ask();
      delete process.env.OPENAI_API_KEY;
      await ask();
    } finally {
      for (const [k, v] of [["OPENAI_API_KEY", saved.o], ["OLLAMA_API_KEY", saved.l]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
      server.stop(true);
    }
    expect(seen).toEqual(["Bearer openai-key", "Bearer ollama-key"]);
  });
});
