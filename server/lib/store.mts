import type { AppState } from "./types.mts";

/** Minimal D1 surface we use (avoids pulling in Cloudflare's global types). */
interface D1Stmt {
  bind(...v: unknown[]): D1Stmt;
  first<T = any>(): Promise<T | null>;
  run(): Promise<{ meta: { changes?: number } }>;
}
interface D1Like {
  prepare(sql: string): D1Stmt;
}

let runtimeEnv: Record<string, any> = {};
export function setEnv(e: Record<string, any> | undefined) {
  runtimeEnv = e || {};
}
export function binding<T = any>(name: string): T | undefined {
  return runtimeEnv[name] as T | undefined;
}
export function env(key: string): string | undefined {
  const v = runtimeEnv[key] ?? (typeof process !== "undefined" ? process.env?.[key] : undefined);
  return typeof v === "string" && v !== "" ? v : undefined;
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

let tableReady: Promise<unknown> | null = null;
function d1KV(d1: D1Like): KV {
  const ready = () =>
    (tableReady ??= d1
      .prepare("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1)")
      .run());
  return {
    async get(key) {
      await ready();
      const row = await d1.prepare("SELECT value, version FROM kv WHERE key = ?").bind(key).first<{ value: string; version: number }>();
      return row ? { data: JSON.parse(row.value), etag: String(row.version) } : null;
    },
    async set(key, value, etag) {
      await ready();
      const json = JSON.stringify(value);
      if (etag !== undefined) {
        const r = await d1.prepare("UPDATE kv SET value = ?, version = version + 1 WHERE key = ? AND version = ?").bind(json, key, Number(etag)).run();
        return (r.meta.changes ?? 0) > 0;
      }
      await d1
        .prepare("INSERT INTO kv (key, value, version) VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1")
        .bind(key, json)
        .run();
      return true;
    },
    async del(key) {
      await ready();
      await d1.prepare("DELETE FROM kv WHERE key = ?").bind(key).run();
    },
  };
}

export function db(): KV {
  if (env("LOCAL_MEMORY_STORE")) return memoryKV;
  const d1 = runtimeEnv.DB as D1Like | undefined;
  if (!d1) throw new Error("Database not configured: bind a D1 database named DB (see README).");
  return d1KV(d1);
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
