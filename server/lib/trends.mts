import { decodeEntities, stripTags } from "./sources.mts";
import { env, getJSON, update } from "./store.mts";
import type { TrendItem, TrendsDoc } from "./types.mts";

/** No-AI trend collection. Every collector is fail-soft: a blocked or changed source just yields nothing. */

const UA = "Mozilla/5.0 (compatible; KnowledgeSwipe/1.0; personal research app)";
const MAX_AGE = 3 * 24 * 3600 * 1000;
const MAX_ITEMS = 320;

async function fetchText(url: string, ms = 7000): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: { "user-agent": UA, accept: "*/*" }, signal: AbortSignal.timeout(ms), redirect: "follow" });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}
async function fetchJSON(url: string, ms = 7000): Promise<any | null> {
  const t = await fetchText(url, ms);
  if (!t) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

export const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return "tr_" + (h >>> 0).toString(36);
}

/** Entries of an RSS (<item>) or Atom (<entry>) feed, found with indexOf to keep CPU low. */
function feedEntries(xml: string, n: number): string[] {
  const kind = xml.includes("<item") ? "item" : "entry";
  const out: string[] = [];
  let i = xml.indexOf(`<${kind}`);
  while (i !== -1 && out.length < n) {
    const j = xml.indexOf(`</${kind}>`, i);
    if (j === -1) break;
    out.push(xml.slice(i, j));
    i = xml.indexOf(`<${kind}`, j);
  }
  return out;
}
function field(x: string, name: string): string {
  const a = x.indexOf(`<${name}`);
  if (a === -1) return "";
  const open = x.indexOf(">", a);
  const b = x.indexOf(`</${name}>`, open);
  if (open === -1 || b === -1) return "";
  return decodeEntities(x.slice(open + 1, b)).trim();
}
function linkOf(x: string): string {
  const l = field(x, "link");
  if (l.startsWith("http")) return l;
  const m = x.match(/<link[^>]*href="([^"]+)"/);
  return m ? decodeEntities(m[1]) : "";
}

interface Src {
  label: string; // shown on the card
  kind: TrendItem["kind"];
  lang: "en" | "de";
  url: string;
  max?: number;
}

async function feed(src: Src): Promise<TrendItem[]> {
  const xml = await fetchText(src.url);
  if (!xml) return [];
  const entries = feedEntries(xml, src.max || 8);
  const now = Date.now();
  return entries
    .map((e, i) => {
      const title = stripTags(field(e, "title"));
      const blurb = stripTags(field(e, "description") || field(e, "summary") || field(e, "content")).slice(0, 240);
      return { title, blurb, url: linkOf(e), score: 1 - i / entries.length } as const;
    })
    .filter((x) => x.title.length > 12)
    .map((x) => ({ id: hash(norm(x.title)), title: x.title, blurb: x.blurb || undefined, label: src.label, kind: src.kind, lang: src.lang, url: x.url, score: x.score, at: now }));
}

const REDDIT = ["worldnews", "science", "technology", "todayilearned", "geopolitics", "space", "history", "economics", "europe", "de", "Futurology", "explainlikeimfive"];

async function reddit(): Promise<TrendItem[]> {
  const out = await Promise.all(
    REDDIT.map((sub) =>
      feed({ label: `Trending on r/${sub}`, kind: "reddit", lang: sub === "de" ? "de" : "en", url: `https://www.reddit.com/r/${sub}/top/.rss?t=day`, max: 6 }),
    ),
  );
  return out.flat();
}

async function wikipedia(): Promise<TrendItem[]> {
  const d = new Date(Date.now() - 36 * 3600 * 1000);
  const path = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}`;
  const items: TrendItem[] = [];
  const now = Date.now();
  for (const lang of ["en", "de"] as const) {
    const j = await fetchJSON(`https://${lang}.wikipedia.org/api/rest_v1/feed/featured/${path}`, 9000);
    if (!j) continue;
    const skip = /^(Main Page|Hauptseite|Special:|Spezial:|Wikipedia:|Portal:|Category:|Kategorie:|File:|Datei:|Help:)/;
    const most = (j.mostread?.articles || []).filter((a: any) => !skip.test(a.title || "")).slice(0, 12);
    most.forEach((a: any, i: number) => {
      const title = String(a.normalizedtitle || a.title || "").replace(/_/g, " ");
      if (!title) return;
      items.push({
        id: hash(norm(title)), title, blurb: String(a.description || a.extract || "").slice(0, 240) || undefined,
        label: `Wikipedia most read (${lang.toUpperCase()})`, kind: "wikipedia", lang, url: a.content_urls?.desktop?.page, score: 1 - i / most.length, at: now,
      });
    });
    (j.news || []).slice(0, 6).forEach((n: any, i: number) => {
      const title = stripTags(String(n.story || ""));
      if (title.length > 20)
        items.push({ id: hash(norm(title)), title: title.slice(0, 160), label: `Wikipedia in the news (${lang.toUpperCase()})`, kind: "wikipedia", lang, url: n.links?.[0]?.content_urls?.desktop?.page, score: 1 - i / 6, at: now });
    });
  }
  return items;
}

async function hackerNews(): Promise<TrendItem[]> {
  const j = await fetchJSON("https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=25");
  const now = Date.now();
  return (j?.hits || [])
    .filter((h: any) => h.title)
    .map((h: any, i: number, all: any[]) => ({
      id: hash(norm(h.title)), title: String(h.title), label: "Hacker News front page", kind: "hn" as const, lang: "en" as const,
      url: `https://news.ycombinator.com/item?id=${h.objectID}`, score: 1 - i / all.length, at: now,
    }));
}

async function lemmy(): Promise<TrendItem[]> {
  const j = await fetchJSON("https://lemmy.world/api/v3/post/list?sort=TopDay&limit=25&type_=All");
  const now = Date.now();
  return (j?.posts || [])
    .filter((p: any) => p.post?.name && String(p.post.name).length > 25 && !/meme|shitpost|funny|pics|comic|196|showerthoughts|tumblr|mildlyinfuriating|nsfw|cats|dogs/i.test(p.community?.name || ""))
    .map((p: any, i: number, all: any[]) => ({
      id: hash(norm(p.post.name)), title: String(p.post.name), label: `Trending on Lemmy (${p.community?.name || "fediverse"})`, kind: "social" as const, lang: "en" as const,
      url: p.post.ap_id, score: 1 - i / all.length, at: now,
    }));
}

async function mastodon(): Promise<TrendItem[]> {
  const j = await fetchJSON("https://mastodon.social/api/v1/trends/links?limit=20");
  const now = Date.now();
  return (Array.isArray(j) ? j : [])
    .filter((l: any) => l.title && String(l.title).length > 12)
    .map((l: any, i: number, all: any[]) => ({
      id: hash(norm(l.title)), title: String(l.title), blurb: String(l.description || "").slice(0, 240) || undefined, label: "Trending on Mastodon", kind: "social" as const,
      lang: (l.language === "de" ? "de" : "en") as "en" | "de", url: l.url, score: 1 - i / all.length, at: now,
    }));
}

async function googleTrends(): Promise<TrendItem[]> {
  const out: TrendItem[] = [];
  for (const [geo, lang] of [["US", "en"], ["DE", "de"]] as const) {
    const xml = await fetchText(`https://trends.google.com/trending/rss?geo=${geo}`);
    if (!xml) continue;
    const entries = feedEntries(xml, 12);
    const now = Date.now();
    entries.forEach((e, i) => {
      const title = stripTags(field(e, "title"));
      const news = stripTags(field(e, "ht:news_item_title"));
      if (title.length < 3) return;
      out.push({ id: hash(norm(title)), title: news ? `${title}: ${news}` : title, label: `Google Trends (${geo})`, kind: "search", lang, url: linkOf(e) || undefined, score: 1 - i / entries.length, at: now });
    });
  }
  return out;
}

async function youtube(): Promise<TrendItem[]> {
  const key = env("YOUTUBE_API_KEY");
  if (!key) return [];
  const out: TrendItem[] = [];
  for (const [region, lang] of [["US", "en"], ["DE", "de"]] as const) {
    const j = await fetchJSON(`https://www.googleapis.com/youtube/v3/videos?part=snippet&chart=mostPopular&maxResults=15&regionCode=${region}&key=${key}`);
    const now = Date.now();
    (j?.items || []).forEach((v: any, i: number, all: any[]) =>
      out.push({ id: hash(norm(v.snippet?.title || String(i))), title: String(v.snippet?.title || ""), label: `YouTube trending (${region})`, kind: "youtube", lang, url: `https://www.youtube.com/watch?v=${v.id}`, score: 1 - i / all.length, at: now }),
    );
  }
  return out.filter((x) => x.title.length > 12);
}

const OUTLETS_EN: Src[] = [
  { label: "BBC News", kind: "outlet", lang: "en", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
  { label: "The Guardian", kind: "outlet", lang: "en", url: "https://www.theguardian.com/world/rss" },
  { label: "DW News", kind: "outlet", lang: "en", url: "https://rss.dw.com/xml/rss-en-all" },
  { label: "Nature", kind: "outlet", lang: "en", url: "https://www.nature.com/nature.rss" },
  { label: "ScienceDaily", kind: "outlet", lang: "en", url: "https://www.sciencedaily.com/rss/top.xml" },
  { label: "Quanta Magazine", kind: "outlet", lang: "en", url: "https://www.quantamagazine.org/feed/", max: 5 },
  { label: "The Conversation", kind: "outlet", lang: "en", url: "https://theconversation.com/global/articles.atom" },
  { label: "Ars Technica", kind: "outlet", lang: "en", url: "https://feeds.arstechnica.com/arstechnica/index", max: 6 },
];
const OUTLETS_DE: Src[] = [
  { label: "Tagesschau", kind: "outlet", lang: "de", url: "https://www.tagesschau.de/index~rss2.xml" },
  { label: "Der Spiegel", kind: "outlet", lang: "de", url: "https://www.spiegel.de/schlagzeilen/index.rss" },
  { label: "Die Zeit", kind: "outlet", lang: "de", url: "https://newsfeed.zeit.de/index" },
  { label: "Deutsche Welle", kind: "outlet", lang: "de", url: "https://rss.dw.com/xml/rss-de-all" },
  { label: "heise online", kind: "outlet", lang: "de", url: "https://www.heise.de/rss/heise-atom.xml", max: 6 },
  { label: "Süddeutsche Zeitung", kind: "outlet", lang: "de", url: "https://rss.sueddeutsche.de/rss/Topthemen" },
];

/** Work is split in parts so each Worker invocation stays within the free plan's small CPU budget. */
export const TREND_PARTS: { name: string; run: () => Promise<TrendItem[]> }[] = [
  { name: "reddit", run: reddit },
  { name: "wikipedia+hn+social+search", run: async () => (await Promise.all([wikipedia(), hackerNews(), lemmy(), mastodon(), googleTrends()])).flat() },
  { name: "outlets-en", run: async () => (await Promise.all(OUTLETS_EN.map(feed))).flat() },
  { name: "outlets-de+youtube", run: async () => (await Promise.all([...OUTLETS_DE.map(feed), youtube()])).flat() },
];

function mockItems(part: number): TrendItem[] {
  const now = Date.now();
  const base = [
    ["Deep sea mining talks stall as countries disagree on rules", "Trending on r/worldnews", "reddit"],
    ["Why octopuses edit their own RNA", "Hacker News front page", "hn"],
    ["Eurovision", "Wikipedia most read (EN)", "wikipedia"],
    ["Neue Studie zu Schlaf und Gedächtnis", "Tagesschau", "outlet"],
  ] as const;
  return [0, 1].flatMap((k) =>
    base.map(([t, label, kind], i) => ({ id: hash(norm(t + part + k)), title: `${t} ${part}${k}`, label: `${label} p${part}`, kind, lang: "en" as const, score: 1 - i / 4, at: now })),
  );
}

export async function collectPart(part: number): Promise<{ part: string; added: number }> {
  const def = TREND_PARTS[part];
  if (!def) throw new Error("Unknown trend part");
  const items = env("MOCK_TRENDS") ? mockItems(part) : await def.run();
  const labels = new Set(items.map((i) => i.label));
  await update<TrendsDoc>("trends", emptyTrends, (doc) => {
    const keep = doc.items.filter((i) => !labels.has(i.label) && Date.now() - i.at < MAX_AGE);
    const seen = new Set(keep.map((i) => i.id));
    const merged = [...keep];
    for (const it of items) if (!seen.has(it.id)) (seen.add(it.id), merged.push(it));
    doc.items = merged.slice(-MAX_ITEMS);
    doc.parts[String(part)] = Date.now();
    doc.updatedAt = Date.now();
    doc.sources = { ...doc.sources, ...Object.fromEntries([...labels].map((l) => [l, items.filter((i) => i.label === l).length])) };
    doc.used = doc.used.slice(-600);
  });
  return { part: def.name, added: items.length };
}

export function emptyTrends(): TrendsDoc {
  return { items: [], used: [], parts: {}, sources: {}, updatedAt: 0 };
}
export async function loadTrends(): Promise<TrendsDoc> {
  return { ...emptyTrends(), ...((await getJSON<TrendsDoc>("trends")) || {}) };
}
export const TREND_STALE_MS = 20 * 3600 * 1000;
export function trendsStale(doc: TrendsDoc): boolean {
  return Date.now() - doc.updatedAt > TREND_STALE_MS || doc.items.length < 8;
}
export async function markUsed(ids: string[]) {
  await update<TrendsDoc>("trends", emptyTrends, (doc) => {
    doc.used = [...doc.used, ...ids].slice(-600);
  });
}

const STOP = new Set("this that with from have will what when where which about their there would could after before into over than then them they been were your more most some such only also just like make made does very much many each other these those being under between against during without within".split(" "));
export function tokens(s: string): Set<string> {
  return new Set(norm(s).split(" ").filter((w) => w.length > 3 && !STOP.has(w)));
}
