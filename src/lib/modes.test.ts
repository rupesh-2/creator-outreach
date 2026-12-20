import { describe, expect, it } from "vitest";
import { allowedEndpoints } from "./llm/providers/compatible";
import { isEmailAllowed, llmProviderAllowed, modes } from "./modes";

describe("operating modes", () => {
  it("defaults: free AI, Apify collection, manual email, paid blocked", () => {
    expect(modes({})).toEqual({ paid: false, ai: "free", scraping: "apify", email: "manual", allowTrainingProviders: false });
  });
  it("downgrades AI_MODE=paid to free unless the paid master switch is on", () => {
    expect(modes({ AI_MODE: "paid" }).ai).toBe("free");
    expect(modes({ AI_MODE: "paid", PAID_INTEGRATIONS_ENABLED: "true" }).ai).toBe("paid");
  });
  it("ignores unknown values", () => {
    expect(modes({ AI_MODE: "everything", SCRAPING_MODE: "bot", EMAIL_MODE: "smtp" })).toMatchObject({ ai: "free", scraping: "apify", email: "manual" });
  });
});

describe("LLM provider policy", () => {
  const free = modes({ AI_MODE: "free" });
  it("blocks every provider when AI is off", () => {
    expect(llmProviderAllowed("groq", modes({ AI_MODE: "disabled" }))).toBe(false);
  });
  it("blocks paid and prompt-training providers in free mode", () => {
    expect(["anthropic", "openai", "deepseek", "gemini", "mistral"].map((p) => llmProviderAllowed(p, free))).toEqual([false, false, false, false, false]);
    expect(["groq", "cerebras", "nvidia", "openrouter", "custom"].every((p) => llmProviderAllowed(p, free))).toBe(true);
  });
  it("allows training providers only when opted in", () => {
    expect(llmProviderAllowed("gemini", modes({ AI_MODE: "free", AI_ALLOW_TRAINING_PROVIDERS: "true" }))).toBe(true);
  });
  it("drops paid endpoints from the Auto chain even when their keys are set", () => {
    const keys = { DEEPSEEK_API_KEY: "d", GROQ_API_KEY: "g", GEMINI_API_KEY: "k", OPENAI_API_KEY: "o" };
    expect(allowedEndpoints({ ...keys, AI_MODE: "free" }).map((e) => e.id)).toEqual(["groq"]);
    expect(allowedEndpoints({ ...keys, AI_MODE: "disabled" })).toEqual([]);
    expect(allowedEndpoints(keys).map((e) => e.id)).toEqual(["groq"]); // unset = free
    const paid = allowedEndpoints({ ...keys, AI_MODE: "paid", PAID_INTEGRATIONS_ENABLED: "1" }).map((e) => e.id);
    expect(paid[0]).toBe("deepseek");
    expect(paid).toContain("openai");
    expect(paid).not.toContain("gemini");
  });
});

describe("invite-only access", () => {
  it("allows everyone when ALLOWED_EMAILS is empty", () => {
    expect(isEmailAllowed("anyone@example.com", {})).toBe(true);
  });
  it("matches the list case-insensitively and rejects others", () => {
    const env = { ALLOWED_EMAILS: "Me@Example.com, other@x.io" };
    expect(isEmailAllowed(" me@example.com ", env)).toBe(true);
    expect(isEmailAllowed("stranger@example.com", env)).toBe(false);
    expect(isEmailAllowed(null, env)).toBe(false);
  });
});

describe("generateJson with AI off", () => {
  it("refuses before touching the cache, the provider or the usage log", async () => {
    const { generateJson } = await import("./llm");
    const { z } = await import("zod");
    const touched: string[] = [];
    const db = { from: (t: string) => (touched.push(t), {}) } as never;
    const prev = process.env.AI_MODE;
    process.env.AI_MODE = "disabled";
    try {
      await expect(
        generateJson({ db, ownerId: "o", task: "t", provider: "free", model: "auto", system: "s", prompt: "p", schema: z.object({}), schemaName: "x" }),
      ).rejects.toThrow(/AI is turned off/);
    } finally {
      if (prev !== undefined) process.env.AI_MODE = prev;
      else delete process.env.AI_MODE;
    }
    expect(touched).toEqual([]);
  });
});
