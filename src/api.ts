import type { AppState, ChatMessage, ResearchRecord, Topic, TreeState, Note, Settings } from "./types";

const KEY = "gkt-passcode";
export const getPasscode = () => localStorage.getItem(KEY) || "";
export const setPasscode = (p: string) => localStorage.setItem(KEY, p);
export const clearPasscode = () => localStorage.removeItem(KEY);

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { "content-type": "application/json", "x-passcode": getPasscode() },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "You seem to be offline.");
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    if (!res.ok) throw new ApiError(res.status, res.status === 504 ? "The server took too long. Please retry." : `Server error ${res.status}`);
  }
  if (!res.ok) throw new ApiError(res.status, data?.error || `Error ${res.status}`);
  return data as T;
}

export const api = {
  health: () => call<{ ok: boolean; provider: string; ai: boolean; passcodeSet: boolean; tavily: boolean }>("GET", "/health"),
  state: () => call<AppState>("GET", "/state"),
  deck: (skipTrends = false) => call<{ added: Topic[]; needTrends?: boolean; parts?: number }>("POST", "/deck", { skipTrends }),
  trendPart: (part: number) => call<{ part: string; added: number }>("POST", "/trends/refresh", { part }),
  trendStatus: () => call<{ updatedAt: number; items: number; unused: number; sources: Record<string, number>; stale: boolean; youtube: boolean; parts: number }>("GET", "/trends/status"),
  decide: (id: string, decision: Topic["status"]) => call<{ topic: Topic }>("POST", `/topics/${id}/decision`, { decision }),
  addTopic: (title: string, fromNoteId?: string) => call<{ topic: Topic }>("POST", "/topics", { title, fromNoteId }),
  addNote: (text: string, topicId?: string) => call<{ note: Note }>("POST", "/notes", { text, topicId }),
  deleteNote: (id: string) => call("DELETE", `/notes/${id}`),
  settings: (s: Partial<Settings>) => call<{ settings: Settings }>("POST", "/settings", s),
  tree: (patch: Record<string, unknown>) => call<{ tree: TreeState }>("POST", "/tree", patch),
  cluster: () => call<{ tree: TreeState }>("POST", "/cluster", {}),
  research: (id: string) => call<ResearchRecord | null>("GET", `/research/${id}`),
  gather: (id: string) => call<{ jobId: string; sources: number; lang: string }>("POST", `/research/${id}/gather`, {}),
  synthesize: (jobId: string) => call<{ ok: boolean }>("POST", `/jobs/${jobId}/synthesize`, {}),
  chat: (id: string) => call<ChatMessage[]>("GET", `/chat/${id}`),
  ask: (id: string, question: string) => call<{ jobId: string; messages: ChatMessage[] }>("POST", `/chat/${id}`, { question }),
  retryAsk: (id: string, msgId: string) => call<{ jobId: string }>("POST", `/chat/${id}/${msgId}/retry`, {}),
};
