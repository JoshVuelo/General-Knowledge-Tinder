import { getStore } from "@netlify/blobs";
import type { AppState } from "./types.mts";

export function env(key: string): string | undefined {
  const n = (globalThis as any).Netlify;
  const v = n?.env?.get ? n.env.get(key) : process.env[key];
  return v === "" ? undefined : v;
}

interface KV {
  get(key: string): Promise<{ data: any; etag?: string } | null>;
  set(key: string, value: any, etag?: string): Promise<boolean>;
  del(key: string): Promise<void>;
}

const mem = new Map<string, { data: string; etag: string }>();
let memCounter = 0;
const memoryKV: KV = {
  async get(key) {
    const e = mem.get(key);
    return e ? { data: JSON.parse(e.data), etag: e.etag } : null;
  },
  async set(key, value, etag) {
    const cur = mem.get(key);
    if (etag !== undefined && cur && cur.etag !== etag) return false;
    mem.set(key, { data: JSON.stringify(value), etag: String(++memCounter) });
    return true;
  },
  async del(key) {
    mem.delete(key);
  },
};

function blobKV(): KV {
  const store = getStore({ name: "gkt", consistency: "strong" });
  return {
    async get(key) {
      const e = await store.getWithMetadata(key, { type: "json" });
      if (e === null) return null;
      return { data: e.data, etag: e.etag };
    },
    async set(key, value, etag) {
      const res = await store.setJSON(key, value, etag ? { onlyIfMatch: etag } : undefined);
      return res.modified !== false;
    },
    async del(key) {
      await store.delete(key);
    },
  };
}

let kv: KV | null = null;
export function db(): KV {
  if (kv) return kv;
  kv = env("LOCAL_MEMORY_STORE") ? memoryKV : blobKV();
  return kv;
}

export async function getJSON<T>(key: string): Promise<T | null> {
  const e = await db().get(key);
  return e ? (e.data as T) : null;
}

export async function putJSON(key: string, value: unknown) {
  await db().set(key, value);
}

/** Read-modify-write with optimistic concurrency. */
export async function update<T>(key: string, init: () => T, fn: (cur: T) => T | void): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const e = await db().get(key);
    const cur: T = e ? e.data : init();
    const next = (fn(cur) ?? cur) as T;
    const ok = await db().set(key, next, e?.etag);
    if (ok) return next;
    await new Promise((r) => setTimeout(r, 80 * (attempt + 1)));
  }
  throw new Error(`Could not update ${key} (busy), please retry`);
}

export function emptyState(): AppState {
  return {
    topics: [],
    notes: [],
    questions: [],
    settings: { exploreRatio: 0.5, aboutMe: "" },
    tree: { branches: [], assign: {}, locked: {}, positions: {} },
  };
}

export function normalizeState(s: AppState | null): AppState {
  const base = emptyState();
  if (!s) return base;
  return {
    ...base,
    ...s,
    settings: { ...base.settings, ...(s.settings || {}) },
    tree: { ...base.tree, ...(s.tree || {}) },
  };
}

export async function loadState(): Promise<AppState> {
  return normalizeState(await getJSON<AppState>("state"));
}

export async function updateState(fn: (s: AppState) => AppState | void): Promise<AppState> {
  return update<AppState>("state", emptyState, (cur) => {
    const s = normalizeState(cur);
    return fn(s) ?? s;
  });
}

export function uid(prefix = ""): string {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
