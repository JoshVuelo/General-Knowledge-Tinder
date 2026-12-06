import { collectPart, loadTrends, TREND_PARTS, trendsStale } from "./lib/trends.mts";
import { clusterTree, generateTopics, SEED_TOPICS } from "./lib/discover.mts";
import { hasLLM, LLMError, providerName } from "./lib/llm.mts";
import { gatherSources, majorityLanguage, makePlan, mockSources, synthesize } from "./lib/research.mts";
import { db, env, getJSON, loadState, putJSON, setEnv, uid, update, updateState } from "./lib/store.mts";
import type { ChatMessage, Job, ResearchRecord, Topic } from "./lib/types.mts";

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function authorize(req: Request) {
  const pass = env("APP_PASSCODE");
  if (!pass) return; // no passcode configured: open access
  if (req.headers.get("x-passcode") !== pass) throw new HttpError(401, "Wrong passcode");
}

async function body(req: Request): Promise<any> {
  try {
    return await req.json();
  } catch {
    return {};
  }
}

async function findTopic(id: string): Promise<Topic> {
  const s = await loadState();
  const t = s.topics.find((x) => x.id === id);
  if (!t) throw new HttpError(404, "Topic not found");
  return t;
}

async function runGather(topic: Topic, question?: string) {
  if (env("MOCK_LLM")) return { sources: mockSources(), plan: {} };
  const plan = await makePlan(topic, question);
  const sources = await gatherSources(plan);
  if (sources.length < 2) throw new HttpError(502, "Could not reach enough sources right now. Try again in a minute.");
  return { sources, plan };
}

type Handler = (req: Request, m: RegExpMatchArray) => Promise<Response>;
const routes: [string, RegExp, Handler][] = [];
const route = (method: string, pattern: string, h: Handler) =>
  routes.push([method, new RegExp("^/api" + pattern.replace(/:(\w+)/g, "([^/]+)") + "$"), h]);

route("GET", "/health", async () => json({ ok: true, provider: providerName(), ai: hasLLM(), passcodeSet: !!env("APP_PASSCODE"), tavily: !!env("TAVILY_API_KEY") }));

route("GET", "/state", async () => json(await loadState()));

route("POST", "/deck", async (req) => {
  const reqBody = await body(req);
  const { min = 9 } = reqBody;
  const state = await loadState();
  const pending = state.topics.filter((t) => t.status === "pending");
  if (pending.length >= min) return json({ added: [] });
  if (!env("MOCK_LLM") || env("MOCK_TRENDS")) {
    // ideas come from the trend pool; if it is empty/old, ask the client to refresh it first (parts run as separate short requests)
    const doc = await loadTrends();
    if (trendsStale(doc) && !reqBody.skipTrends) return json({ added: [], needTrends: true, parts: TREND_PARTS.length });
  }
  let added: Topic[] = [];
  if (!state.topics.length) added = SEED_TOPICS.map((s) => ({ ...s, id: uid("t_"), createdAt: Date.now() }));
  added.push(...(await generateTopics(state, 10)));
  const titles = new Set(state.topics.map((t) => t.title.toLowerCase()));
  added = added.filter((t) => !titles.has(t.title.toLowerCase()));
  await updateState((s) => {
    s.topics.push(...added);
  });
  return json({ added });
});

route("POST", "/trends/refresh", async (req) => {
  const { part } = await body(req);
  const n = Number(part);
  if (!Number.isInteger(n) || n < 0 || n >= TREND_PARTS.length) throw new HttpError(400, "Bad part");
  return json(await collectPart(n));
});

route("GET", "/trends/status", async () => {
  const doc = await loadTrends();
  return json({ updatedAt: doc.updatedAt, items: doc.items.length, unused: doc.items.filter((i) => !doc.used.includes(i.id)).length, sources: doc.sources, stale: trendsStale(doc), youtube: !!env("YOUTUBE_API_KEY"), parts: TREND_PARTS.length });
});

route("POST", "/topics/:id/decision", async (req, m) => {
  const { decision } = await body(req);
  if (!["liked", "disliked", "saved", "pending"].includes(decision)) throw new HttpError(400, "Bad decision");
  let topic: Topic | undefined;
  await updateState((s) => {
    topic = s.topics.find((t) => t.id === m[1]);
    if (!topic) throw new HttpError(404, "Topic not found");
    topic.status = decision;
    topic.decidedAt = Date.now();
    if (decision !== "liked") {
      delete s.tree.assign[topic.id];
      delete s.tree.positions[topic.id];
    }
  });
  return json({ topic });
});

route("POST", "/topics", async (req) => {
  // add an own topic directly (e.g. from a quick thought) as liked
  const { title, category, fromNoteId } = await body(req);
  if (!title || String(title).length < 2) throw new HttpError(400, "Title required");
  const topic: Topic = {
    id: uid("t_"),
    title: String(title).slice(0, 90),
    teaser: "Added by you.",
    category: String(category || "My ideas"),
    tags: [],
    mode: "interest",
    status: "liked",
    createdAt: Date.now(),
    decidedAt: Date.now(),
    fromNoteId,
  };
  await updateState((s) => {
    s.topics.push(topic);
  });
  return json({ topic });
});

route("POST", "/notes", async (req) => {
  const { text, topicId } = await body(req);
  if (!text || !String(text).trim()) throw new HttpError(400, "Empty note");
  const note = { id: uid("n_"), text: String(text).trim().slice(0, 1000), createdAt: Date.now(), topicId: topicId || undefined };
  await updateState((s) => {
    s.notes.push(note);
  });
  return json({ note });
});

route("DELETE", "/notes/:id", async (_req, m) => {
  await updateState((s) => {
    s.notes = s.notes.filter((n) => n.id !== m[1]);
    delete s.tree.assign[m[1]];
    delete s.tree.positions[m[1]];
  });
  return json({ ok: true });
});

route("POST", "/settings", async (req) => {
  const b = await body(req);
  const s = await updateState((s) => {
    if (typeof b.exploreRatio === "number") s.settings.exploreRatio = Math.min(1, Math.max(0, b.exploreRatio));
    if (typeof b.aboutMe === "string") s.settings.aboutMe = b.aboutMe.slice(0, 1500);
  });
  return json({ settings: s.settings });
});

route("POST", "/tree", async (req) => {
  const b = await body(req);
  const s = await updateState((s) => {
    if (b.positions) s.tree.positions = { ...s.tree.positions, ...b.positions };
    if (b.resetPositions) s.tree.positions = {};
    if (b.assign) {
      for (const [k, v] of Object.entries(b.assign as Record<string, string>)) {
        s.tree.assign[k] = v;
        s.tree.locked[k] = true;
      }
    }
    if (b.branchParent) {
      const br = s.tree.branches.find((x) => x.id === b.branchParent.id);
      if (br && b.branchParent.parent !== br.id) {
        br.parent = b.branchParent.parent || null;
        br.manual = true;
      }
    }
    if (b.newBranch?.label) s.tree.branches.push({ id: uid("b_"), label: String(b.newBranch.label).slice(0, 40), parent: b.newBranch.parent || null, manual: true });
    if (b.renameBranch?.id) {
      const br = s.tree.branches.find((x) => x.id === b.renameBranch.id);
      if (br) {
        br.label = String(b.renameBranch.label || br.label).slice(0, 40);
        br.manual = true;
      }
    }
  });
  return json({ tree: s.tree });
});

route("POST", "/cluster", async () => {
  const state = await loadState();
  const tree = await clusterTree(state);
  const s = await updateState((s) => {
    s.tree = { ...tree, positions: s.tree.positions, locked: s.tree.locked };
  });
  return json({ tree: s.tree });
});

route("GET", "/research/:id", async (_req, m) => json((await getJSON<ResearchRecord>(`research/${m[1]}`)) || null));

route("POST", "/research/:id/gather", async (_req, m) => {
  const topic = await findTopic(m[1]);
  await putJSON(`research/${topic.id}`, { status: "gathering", updatedAt: Date.now() } satisfies ResearchRecord);
  try {
    const { sources, plan } = await runGather(topic);
    const job: Job = { id: uid("j_"), kind: "topic", topicId: topic.id, createdAt: Date.now(), sources, plan, lang: majorityLanguage(sources) };
    await putJSON(`jobs/${job.id}`, job);
    await putJSON(`research/${topic.id}`, { status: "synthesizing", updatedAt: Date.now(), jobId: job.id } satisfies ResearchRecord);
    return json({ jobId: job.id, sources: sources.length, lang: job.lang });
  } catch (e: any) {
    await putJSON(`research/${topic.id}`, { status: "error", updatedAt: Date.now(), error: e.message } satisfies ResearchRecord);
    throw e;
  }
});

route("GET", "/chat/:id", async (_req, m) => json((await getJSON<ChatMessage[]>(`chat/${m[1]}`)) || []));

route("POST", "/chat/:id", async (req, m) => {
  const { question } = await body(req);
  if (!question || !String(question).trim()) throw new HttpError(400, "Empty question");
  const q = String(question).trim().slice(0, 500);
  const topic = await findTopic(m[1]);
  const userMsg: ChatMessage = { id: uid("m_"), role: "user", text: q, createdAt: Date.now() };
  const botMsg: ChatMessage = { id: uid("m_"), role: "assistant", text: "", createdAt: Date.now(), status: "gathering" };
  const key = `chat/${topic.id}`;
  await update<ChatMessage[]>(key, () => [], (msgs) => {
    msgs.push(userMsg, botMsg);
  });
  await updateState((s) => {
    s.questions.push({ id: userMsg.id, topicId: topic.id, text: q, createdAt: Date.now() });
  });
  const setBot = (patch: Partial<ChatMessage>) =>
    update<ChatMessage[]>(key, () => [], (msgs) => {
      const b = msgs.find((x) => x.id === botMsg.id);
      if (b) Object.assign(b, patch);
    });
  try {
    const { sources, plan } = await runGather(topic, q);
    const job: Job = { id: uid("j_"), kind: "chat", topicId: topic.id, msgId: botMsg.id, question: q, createdAt: Date.now(), sources, plan, lang: majorityLanguage(sources) };
    await putJSON(`jobs/${job.id}`, job);
    const msgs = await setBot({ status: "synthesizing", jobId: job.id });
    return json({ jobId: job.id, messages: msgs });
  } catch (e: any) {
    await setBot({ status: "error", error: e.message });
    throw e;
  }
});

route("POST", "/chat/:id/:msg/retry", async (_req, m) => {
  const key = `chat/${m[1]}`;
  const msgs = (await getJSON<ChatMessage[]>(key)) || [];
  const idx = msgs.findIndex((x) => x.id === m[2]);
  const q = msgs[idx - 1];
  if (idx < 1 || q.role !== "user") throw new HttpError(404, "Message not found");
  const topic = await findTopic(m[1]);
  const setBot = (patch: Partial<ChatMessage>) =>
    update<ChatMessage[]>(key, () => [], (all) => {
      const b = all.find((x) => x.id === m[2]);
      if (b) Object.assign(b, patch);
    });
  await setBot({ status: "gathering", error: undefined });
  try {
    const { sources, plan } = await runGather(topic, q.text);
    const job: Job = { id: uid("j_"), kind: "chat", topicId: topic.id, msgId: m[2], question: q.text, createdAt: Date.now(), sources, plan, lang: majorityLanguage(sources) };
    await putJSON(`jobs/${job.id}`, job);
    await setBot({ status: "synthesizing", jobId: job.id });
    return json({ jobId: job.id });
  } catch (e: any) {
    await setBot({ status: "error", error: e.message });
    throw e;
  }
});

route("POST", "/jobs/:id/synthesize", async (_req, m) => {
  const job = await getJSON<Job>(`jobs/${m[1]}`);
  if (!job) throw new HttpError(404, "Job not found or already finished");
  const state = await loadState();
  const topic = state.topics.find((t) => t.id === job.topicId);
  if (!topic) throw new HttpError(404, "Topic not found");
  const fail = async (msg: string) => {
    if (job.kind === "topic") await putJSON(`research/${topic.id}`, { status: "error", updatedAt: Date.now(), error: msg, jobId: job.id });
    else
      await update<ChatMessage[]>(`chat/${topic.id}`, () => [], (msgs) => {
        const b = msgs.find((x) => x.id === job.msgId);
        if (b) Object.assign(b, { status: "error", error: msg });
      });
  };
  try {
    let context: string | undefined;
    if (job.kind === "chat") {
      const base = await getJSON<ResearchRecord>(`research/${topic.id}`);
      const msgs = (await getJSON<ChatMessage[]>(`chat/${topic.id}`)) || [];
      const prev = msgs
        .filter((x) => x.role === "assistant" && x.result && x.id !== job.msgId)
        .slice(-2)
        .map((x) => `Q: ${x.result!.title}\nA: ${x.result!.tldr}`);
      context = [base?.result?.tldr, ...prev].filter(Boolean).join("\n");
    }
    const result = await synthesize({ topic, sources: job.sources, lang: job.lang, aboutMe: state.settings.aboutMe, question: job.question, context });
    if (job.kind === "topic") await putJSON(`research/${topic.id}`, { status: "done", updatedAt: Date.now(), result } satisfies ResearchRecord);
    else
      await update<ChatMessage[]>(`chat/${topic.id}`, () => [], (msgs) => {
        const b = msgs.find((x) => x.id === job.msgId);
        if (b) Object.assign(b, { status: "done", text: result.answer || result.tldr, result, error: undefined });
      });
    await db().del(`jobs/${job.id}`);
    return json({ ok: true, result });
  } catch (e: any) {
    await fail(e.message);
    throw e;
  }
});

export async function handleApi(req: Request, runtimeEnv?: Record<string, any>): Promise<Response> {
  setEnv(runtimeEnv);
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/$/, "");
  try {
    if (path !== "/api/health") authorize(req);
    for (const [method, re, h] of routes) {
      if (method !== req.method) continue;
      const m = path.match(re);
      if (m) return await h(req, m);
    }
    return json({ error: "Not found" }, 404);
  } catch (e: any) {
    const status = e instanceof HttpError || e instanceof LLMError ? e.status : 500;
    if (status >= 500) console.error(e);
    return json({ error: e.message || "Server error" }, status);
  }
}

/** Cron entry point: each scheduled trigger collects one part of the trend sources. */
export async function runScheduled(cron: string, crons: string[], runtimeEnv?: Record<string, any>) {
  setEnv(runtimeEnv);
  const part = Math.max(0, crons.indexOf(cron));
  try {
    console.log("trends", JSON.stringify(await collectPart(part)));
  } catch (e) {
    console.error("trend collection failed", e);
  }
}
