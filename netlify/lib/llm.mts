import { env } from "./store.mts";

export class LLMError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

const GEMINI_FALLBACKS = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-flash-latest", "gemini-2.5-flash"];
let workingGeminiModel: string | null = null;

/** Gemini is preferred whenever its key is set. Netlify's AI Gateway can inject an ANTHROPIC_API_KEY
 *  on its own, so Claude is only used when chosen explicitly (AI_PROVIDER=anthropic) or as the last resort. */
function provider(): "mock" | "anthropic" | "gemini" | "none" {
  if (env("MOCK_LLM")) return "mock";
  if (env("AI_PROVIDER") === "anthropic" && env("ANTHROPIC_API_KEY")) return "anthropic";
  if (env("GEMINI_API_KEY")) return "gemini";
  if (env("ANTHROPIC_API_KEY")) return "anthropic";
  return "none";
}

export function providerName(): string {
  const p = provider();
  if (p === "mock" || p === "none") return p;
  if (p === "anthropic") return `anthropic:${env("ANTHROPIC_MODEL") || "claude-sonnet-5-5"}`;
  return `gemini:${env("GEMINI_MODEL") || workingGeminiModel || GEMINI_FALLBACKS[0]}`;
}

export function hasLLM(): boolean {
  return providerName() !== "none";
}

function parseJSON(text: string): any {
  let t = text.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  try {
    return JSON.parse(t);
  } catch {
    const start = t.search(/[[{]/);
    const end = Math.max(t.lastIndexOf("}"), t.lastIndexOf("]"));
    if (start >= 0 && end > start) return JSON.parse(t.slice(start, end + 1));
    throw new LLMError("AI returned malformed JSON");
  }
}

async function gemini(system: string, prompt: string, temperature: number, maxTokens: number): Promise<string> {
  const key = env("GEMINI_API_KEY")!;
  const candidates = env("GEMINI_MODEL") ? [env("GEMINI_MODEL")!] : workingGeminiModel ? [workingGeminiModel] : GEMINI_FALLBACKS;
  let lastErr = "";
  for (const model of candidates) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature, maxOutputTokens: maxTokens, responseMimeType: "application/json" },
      }),
    });
    if (res.status === 404 || res.status === 400) {
      lastErr = `${model}: ${res.status} ${(await res.text()).slice(0, 200)}`;
      if (res.status === 404) continue;
      throw new LLMError(`Gemini error ${lastErr}`);
    }
    if (res.status === 429) throw new LLMError("Gemini free-tier rate limit reached. Wait a minute and try again.", 429);
    if (!res.ok) throw new LLMError(`Gemini error ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data: any = await res.json();
    workingGeminiModel = model;
    const text = (data.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("");
    if (!text) throw new LLMError(`Gemini returned no text (${data.candidates?.[0]?.finishReason || "unknown"})`);
    return text;
  }
  throw new LLMError(`No Gemini model available. Last error: ${lastErr}`);
}

async function anthropic(system: string, prompt: string, temperature: number, maxTokens: number): Promise<string> {
  const res = await fetch(`${(env("ANTHROPIC_BASE_URL") || "https://api.anthropic.com").replace(/\/$/, "")}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": env("ANTHROPIC_API_KEY")!,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: env("ANTHROPIC_MODEL") || "claude-sonnet-5-5",
      max_tokens: maxTokens,
      temperature,
      system: system + "\nRespond with a single JSON value only, no prose, no code fences.",
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (res.status === 429) throw new LLMError("Anthropic rate limit reached. Try again shortly.", 429);
  if (!res.ok) throw new LLMError(`Anthropic error ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data: any = await res.json();
  return (data.content || []).map((b: any) => (b.type === "text" ? b.text : "")).join("");
}

export type MockFn = (prompt: string) => unknown;

export async function llmJSON<T = any>(
  opts: { system: string; prompt: string; temperature?: number; maxTokens?: number; mock: MockFn },
): Promise<T> {
  const { system, prompt, temperature = 0.4, maxTokens = 8192 } = opts;
  const p = provider();
  if (p === "mock") return opts.mock(prompt) as T;
  let text: string;
  if (p === "anthropic") text = await anthropic(system, prompt, temperature, maxTokens);
  else if (p === "gemini") text = await gemini(system, prompt, temperature, maxTokens);
  else throw new LLMError("No AI key configured. Add GEMINI_API_KEY in Netlify environment variables.", 503);
  return parseJSON(text) as T;
}
