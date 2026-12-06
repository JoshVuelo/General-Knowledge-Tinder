import { binding, env } from "./store.mts";

export class LLMError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

const GEMINI_FALLBACKS = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-flash-latest", "gemini-2.5-flash", "gemini-2.5-flash-lite"];
let workingGeminiModel: string | null = null;

// Order matters: gemma-4 (4B active params, reasoning switched off) is fast and cheap; the others are backups.
const WORKERS_AI_MODELS = ["@cf/google/gemma-4-26b-a4b-it", "@cf/zai-org/glm-4.7-flash", "@cf/nvidia/nemotron-3-120b-a12b"];
const NO_THINKING = new Set(["@cf/google/gemma-4-26b-a4b-it", "@cf/nvidia/nemotron-3-120b-a12b"]);

/** Which engines are configured. Order is decided per call (fast jobs prefer the Cloudflare model). */
function engines() {
  return {
    mock: !!env("MOCK_LLM"),
    anthropicFirst: env("AI_PROVIDER") === "anthropic" && !!env("ANTHROPIC_API_KEY"),
    gemini: !!env("GEMINI_API_KEY"),
    anthropic: !!env("ANTHROPIC_API_KEY"),
    workers: !!binding("AI"),
  };
}

export function providerName(): string {
  const e = engines();
  if (e.mock) return "mock";
  const parts: string[] = [];
  if (e.anthropicFirst) parts.push(`anthropic:${env("ANTHROPIC_MODEL") || "claude-sonnet-5-5"}`);
  if (e.gemini) parts.push(`gemini:${env("GEMINI_MODEL") || workingGeminiModel || GEMINI_FALLBACKS[0]}`);
  if (e.workers) parts.push("cloudflare:" + WORKERS_AI_MODELS[0].split("/").pop());
  if (!parts.length && e.anthropic) parts.push(`anthropic:${env("ANTHROPIC_MODEL") || "claude-sonnet-5-5"}`);
  return parts.length ? parts.join(" + ") : "none";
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

/** Ask the API which text models this key can actually call, newest flash models first. */
async function listGeminiModels(key: string): Promise<string[]> {
  try {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", {
      headers: { "x-goog-api-key": key },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return [];
    const data: any = await res.json();
    const names: string[] = (data.models || [])
      .filter((m: any) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m: any) => String(m.name).replace(/^models\//, ""))
      .filter((n: string) => /flash/.test(n) && !/tts|live|image|audio|embed|robotics|computer|thinking|exp|vision|omni/.test(n));
    const rank = (n: string) => (/preview|latest/.test(n) ? 1 : 0) + (/lite/.test(n) ? 0.5 : 0);
    return names.sort((a, b) => rank(a) - rank(b) || b.localeCompare(a)).slice(0, 6);
  } catch {
    return [];
  }
}

async function gemini(system: string, prompt: string, temperature: number, maxTokens: number, fast = false): Promise<string> {
  const key = env("GEMINI_API_KEY")!;
  const deadline = Date.now() + 45_000; // Cloudflare lets requests wait on the network far longer than 30s; its edge gives up at ~100s
  let listed: string[] = [];
  if (!workingGeminiModel && !env("GEMINI_MODEL")) listed = await listGeminiModels(key);
  // Reliable, fast free-tier model first; newer ones are often overloaded or have no free quota.
  const order = [env("GEMINI_MODEL"), ...(fast ? ["gemini-2.5-flash-lite"] : []), workingGeminiModel, "gemini-2.5-flash", ...listed, "gemini-2.5-flash-lite", ...GEMINI_FALLBACKS].filter((m): m is string => !!m);
  const candidates = [...new Set(order)];
  const errors: string[] = [];
  let useThinking = true;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    const remaining = deadline - Date.now();
    if (remaining < 4000) break;
    const budget = Math.min(remaining, fast ? 14_000 : 22_000);
    const thinking = !useThinking ? {} : /gemini-3/.test(model) ? { thinkingConfig: { thinkingLevel: "low" } } : model === "gemini-2.5-flash" ? { thinkingConfig: { thinkingBudget: 0 } } : {};
    let res: Response;
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        signal: AbortSignal.timeout(budget),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature,
            maxOutputTokens: maxTokens,
            responseMimeType: "application/json",
            ...thinking,
          },
        }),
      });
    } catch (e: any) {
      const why = e?.name === "TimeoutError" ? "timed out" : `network error: ${e?.cause?.code || e?.message || e}`;
      console.error(`Gemini ${model} ${why}`);
      errors.push(`${model}: ${why}`);
      continue;
    }
    if (res.status === 400 && useThinking && Object.keys(thinking).length) {
      const t = await res.text();
      if (/think/i.test(t)) {
        useThinking = false;
        i--; // retry same model without the thinking option
        continue;
      }
      throw new LLMError(`Gemini error 400: ${t.slice(0, 300)}`);
    }
    if (res.status === 429 || res.status === 404 || res.status >= 500) {
      const body = await res.text().catch(() => "");
      let msg = body.slice(0, 160).replace(/\s+/g, " ");
      try {
        const j = JSON.parse(body);
        msg = String(j?.error?.message || msg).replace(/\s+/g, " ").slice(0, 220);
      } catch {}
      console.error(`Gemini ${model} ${res.status}: ${body.slice(0, 600)}`);
      errors.push(`${model}: ${res.status} ${msg}`);
      continue; // try the next model (each has its own free quota and load)
    }
    if (!res.ok) throw new LLMError(`Gemini error ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data: any = await res.json();
    const text = (data.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("");
    if (!text) {
      errors.push(`${model}: empty (${data.candidates?.[0]?.finishReason || "unknown"})`);
      continue;
    }
    workingGeminiModel = model;
    return text;
  }
  const busy = errors.some((e) => /503|429|timed out/.test(e));
  throw new LLMError(
    busy ? `Gemini is busy or rate-limited right now (${errors.join(", ")}). Please try again in a minute.` : `No Gemini model answered: ${errors.join(", ")}`,
    busy ? 503 : 502,
  );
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

async function workersAI(system: string, prompt: string, temperature: number, maxTokens: number): Promise<string> {
  const ai = binding<{ run(model: string, input: unknown): Promise<any> }>("AI");
  if (!ai) throw new LLMError("Cloudflare AI is not bound.", 503);
  const errors: string[] = [];
  for (const model of WORKERS_AI_MODELS) {
    try {
      const out: any = await ai.run(model, {
        messages: [
          { role: "system", content: system + "\nRespond with a single JSON value only." },
          { role: "user", content: prompt },
        ],
        max_tokens: maxTokens,
        temperature,
        response_format: { type: "json_object" },
        ...(NO_THINKING.has(model) ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      });
      let text: unknown = out?.response ?? out?.choices?.[0]?.message?.content ?? out?.result?.response;
      if (text && typeof text === "object") text = JSON.stringify(text);
      if (typeof text === "string" && text.trim()) return text;
      errors.push(`${model.split("/").pop()}: empty answer`);
    } catch (e: any) {
      errors.push(`${model.split("/").pop()}: ${String(e?.message || e).slice(0, 120)}`);
    }
  }
  throw new LLMError(`Cloudflare AI failed (${errors.join("; ")})`, 503);
}

export type MockFn = (prompt: string) => unknown;

export async function llmJSON<T = any>(
  opts: { system: string; prompt: string; temperature?: number; maxTokens?: number; fast?: boolean; mock: MockFn },
): Promise<T> {
  const { system, prompt, temperature = 0.4, maxTokens = 8192 } = opts;
  const e = engines();
  if (e.mock) return opts.mock(prompt) as T;
  type Step = [string, () => Promise<string>];
  const steps: Step[] = [];
  if (e.anthropicFirst) steps.push(["Anthropic", () => anthropic(system, prompt, temperature, maxTokens)]);
  const g: Step = ["Gemini", () => gemini(system, prompt, temperature, maxTokens, opts.fast)];
  const w: Step = ["Cloudflare AI", () => workersAI(system, prompt, temperature, maxTokens)];
  if (e.gemini && e.workers) steps.push(...(opts.fast ? [w, g] : [g, w]));
  else if (e.gemini) steps.push(g);
  else if (e.workers) steps.push(w);
  if (!steps.length && e.anthropic) steps.push(["Anthropic", () => anthropic(system, prompt, temperature, maxTokens)]);
  if (!steps.length) throw new LLMError("No AI configured. Add GEMINI_API_KEY in the Cloudflare project's variables.", 503);
  const failures: string[] = [];
  let status = 502;
  for (const [name, run] of steps) {
    try {
      return parseJSON(await run()) as T;
    } catch (err: any) {
      failures.push(`${name}: ${err.message}`);
      status = err.status || status;
    }
  }
  throw new LLMError(failures.join(" | "), status);
}
