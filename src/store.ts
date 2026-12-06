import { useSyncExternalStore } from "react";
import { api, ApiError } from "./api";
import type { AppState, ChatMessage, ResearchRecord, Topic, TreeState } from "./types";

interface UIState {
  app: AppState | null;
  loading: boolean;
  authError: string | null;
  deckLoading: boolean;
  deckError: string | null;
  research: Record<string, ResearchRecord | null | undefined>;
  chats: Record<string, ChatMessage[] | undefined>;
  queued: Record<string, boolean>;
  clustering: boolean;
  toast: { text: string; topicId?: string } | null;
  lastDecision: { id: string; prev: Topic["status"] } | null;
}

let state: UIState = {
  app: null,
  loading: true,
  authError: null,
  deckLoading: false,
  deckError: null,
  research: {},
  chats: {},
  queued: {},
  clustering: false,
  toast: null,
  lastDecision: null,
};
const listeners = new Set<() => void>();
function set(patch: Partial<UIState> | ((s: UIState) => Partial<UIState>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  listeners.forEach((l) => l());
}
function setApp(fn: (a: AppState) => AppState) {
  if (state.app) set({ app: fn(state.app) });
}
export function useStore<T>(sel: (s: UIState) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => sel(state),
  );
}
export const getState = () => state;

let toastTimer: any;
export function toast(text: string, topicId?: string) {
  clearTimeout(toastTimer);
  set({ toast: { text, topicId } });
  toastTimer = setTimeout(() => set({ toast: null }), 4500);
}
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------- serial AI queue (free tiers have tight per-minute limits) ----------
let chain: Promise<unknown> = Promise.resolve();
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const p = chain.then(task, task);
  chain = p.catch(() => {});
  return p;
}

// ---------- loading ----------
export async function load() {
  set({ loading: true, authError: null });
  try {
    const app = await api.state();
    set({ app, loading: false });
    refillDeck();
  } catch (e) {
    set({ loading: false, authError: e instanceof ApiError && e.status === 401 ? "Wrong passcode" : errMsg(e) });
  }
}

async function syncTopics(): Promise<boolean> {
  try {
    const fresh = await api.state();
    const have = new Set(state.app?.topics.map((t) => t.id));
    const missing = fresh.topics.filter((t) => !have.has(t.id));
    if (missing.length) setApp((a) => ({ ...a, topics: [...a.topics, ...missing] }));
    return missing.some((t) => t.status === "pending");
  } catch {
    return false;
  }
}

export async function refillDeck(force = false) {
  const s = state;
  if (!s.app || s.deckLoading) return;
  const pending = s.app.topics.filter((t) => t.status === "pending").length;
  if (pending >= 8 && !force) return;
  set({ deckLoading: true, deckError: null });
  try {
    // own request, not queued behind slow research runs
    let res = await api.deck();
    if (res.needTrends) {
      // collect today's trends (no AI): one short request per part
      await refreshTrends(res.parts || 4);
      res = await api.deck(true);
    }
    const { added } = res;
    setApp((a) => ({ ...a, topics: [...a.topics, ...added] }));
    // the server may already hold cards this device has not seen (e.g. a response that got lost)
    if (!added.length) await syncTopics();
    set({ deckLoading: false });
  } catch (e) {
    // the server often finished the batch even though the answer never arrived: pick it up
    const found = await syncTopics();
    set({ deckLoading: false, deckError: found ? null : errMsg(e) });
  }
}

export async function refreshTrends(parts = 4) {
  for (let i = 0; i < parts; i++) await api.trendPart(i).catch(() => {});
}

// ---------- swiping ----------
export async function decide(id: string, decision: Topic["status"]) {
  const t = state.app?.topics.find((x) => x.id === id);
  if (!t) return;
  const prev = t.status;
  setApp((a) => ({ ...a, topics: a.topics.map((x) => (x.id === id ? { ...x, status: decision, decidedAt: Date.now() } : x)) }));
  set({ lastDecision: { id, prev } });
  try {
    await api.decide(id, decision);
    if (decision === "liked") {
      toast(`Added to your Library: "${t.title}". Open it when you want to dive in.`);
    }
  } catch (e) {
    setApp((a) => ({ ...a, topics: a.topics.map((x) => (x.id === id ? { ...x, status: prev } : x)) }));
    toast(errMsg(e));
  }
  refillDeck();
}

export async function undo() {
  const ld = state.lastDecision;
  if (!ld) return;
  set({ lastDecision: null });
  await decide(ld.id, ld.prev);
  set({ lastDecision: null });
}

// ---------- research ----------
const STALE_MS = 4 * 60 * 1000;
export async function loadResearch(id: string) {
  try {
    const r = await api.research(id);
    set((s) => ({ research: { ...s.research, [id]: r } }));
    if (!r && state.app?.topics.find((t) => t.id === id)?.status === "liked") startResearch(id);
    else if (r?.status === "synthesizing" && r.jobId && Date.now() - r.updatedAt < STALE_MS * 4 && !state.queued[id]) resumeSynthesis(id, r.jobId);
  } catch (e) {
    set((s) => ({ research: { ...s.research, [id]: { status: "error", updatedAt: Date.now(), error: errMsg(e) } } }));
  }
}

export function isStale(r?: ResearchRecord | null) {
  return !!r && (r.status === "gathering" || r.status === "synthesizing") && Date.now() - r.updatedAt > STALE_MS;
}

function markQueued(id: string, v: boolean) {
  set((s) => ({ queued: { ...s.queued, [id]: v } }));
}

export function startResearch(id: string) {
  if (state.queued[id]) return;
  markQueued(id, true);
  set((s) => ({ research: { ...s.research, [id]: { status: "gathering", updatedAt: Date.now() } } }));
  enqueue(async () => {
    try {
      const { jobId } = await api.gather(id);
      set((s) => ({ research: { ...s.research, [id]: { status: "synthesizing", updatedAt: Date.now(), jobId } } }));
      await api.synthesize(jobId);
    } catch (e) {
      set((s) => ({ research: { ...s.research, [id]: { status: "error", updatedAt: Date.now(), error: errMsg(e) } } }));
    }
    const r = await api.research(id).catch(() => null);
    if (r) set((s) => ({ research: { ...s.research, [id]: r } }));
    markQueued(id, false);
  });
}

function resumeSynthesis(id: string, jobId: string) {
  markQueued(id, true);
  enqueue(async () => {
    try {
      await api.synthesize(jobId);
    } catch {}
    const r = await api.research(id).catch(() => null);
    set((s) => ({ research: { ...s.research, [id]: r } }));
    markQueued(id, false);
  });
}

// ---------- rabbit-hole chat ----------
export async function loadChat(id: string) {
  try {
    const msgs = await api.chat(id);
    set((s) => ({ chats: { ...s.chats, [id]: msgs } }));
    for (const m of msgs) if (m.status === "synthesizing" && m.jobId && !state.queued[m.id]) resumeChat(id, m.id, m.jobId);
  } catch {}
}

function resumeChat(topicId: string, msgId: string, jobId: string) {
  markQueued(msgId, true);
  enqueue(async () => {
    try {
      await api.synthesize(jobId);
    } catch {}
    markQueued(msgId, false);
    await loadChat(topicId);
  });
}

export function ask(topicId: string, question: string) {
  const temp: ChatMessage[] = [
    { id: "tmp_u", role: "user", text: question, createdAt: Date.now() },
    { id: "tmp_a", role: "assistant", text: "", createdAt: Date.now(), status: "gathering" },
  ];
  set((s) => ({ chats: { ...s.chats, [topicId]: [...(s.chats[topicId] || []), ...temp] } }));
  setApp((a) => ({ ...a, questions: [...a.questions, { id: "tmp_q" + Date.now(), topicId, text: question, createdAt: Date.now() }] }));
  enqueue(async () => {
    try {
      const { jobId, messages } = await api.ask(topicId, question);
      set((s) => ({ chats: { ...s.chats, [topicId]: messages } }));
      await api.synthesize(jobId);
    } catch (e) {
      toast(errMsg(e));
    }
    await loadChat(topicId);
    api.state().then((app) => set({ app })).catch(() => {});
  });
}

export function retryAsk(topicId: string, msgId: string) {
  enqueue(async () => {
    try {
      const { jobId } = await api.retryAsk(topicId, msgId);
      await loadChat(topicId);
      await api.synthesize(jobId);
    } catch (e) {
      toast(errMsg(e));
    }
    await loadChat(topicId);
  });
  set((s) => ({
    chats: { ...s.chats, [topicId]: (s.chats[topicId] || []).map((m) => (m.id === msgId ? { ...m, status: "gathering", error: undefined } : m)) },
  }));
}

// ---------- notes, topics, settings ----------
export async function addNote(text: string, topicId?: string) {
  const { note } = await api.addNote(text, topicId);
  setApp((a) => ({ ...a, notes: [...a.notes, note] }));
  toast("Thought saved. It will steer new topics and appears in your tree.");
}
export async function deleteNote(id: string) {
  setApp((a) => ({ ...a, notes: a.notes.filter((n) => n.id !== id) }));
  await api.deleteNote(id).catch((e) => toast(errMsg(e)));
}
export async function addOwnTopic(title: string, fromNoteId?: string) {
  const { topic } = await api.addTopic(title, fromNoteId);
  setApp((a) => ({ ...a, topics: [...a.topics, topic] }));
  startResearch(topic.id);
  return topic;
}
export async function saveSettings(patch: Partial<AppState["settings"]>) {
  setApp((a) => ({ ...a, settings: { ...a.settings, ...patch } }));
  await api.settings(patch).catch((e) => toast(errMsg(e)));
}

// ---------- tree ----------
export async function treePatch(patch: Record<string, unknown>, optimistic?: (t: TreeState) => TreeState) {
  if (optimistic) setApp((a) => ({ ...a, tree: optimistic(a.tree) }));
  try {
    const { tree } = await api.tree(patch);
    if (!patch.positions) setApp((a) => ({ ...a, tree }));
  } catch (e) {
    toast(errMsg(e));
  }
}
export async function regroup() {
  if (state.clustering) return;
  set({ clustering: true });
  try {
    const { tree } = await enqueue(() => api.cluster());
    setApp((a) => ({ ...a, tree }));
  } catch (e) {
    toast(errMsg(e));
  }
  set({ clustering: false });
}
