import { env } from "./store.mts";
import type { Source, SourceType } from "./types.mts";

const UA = "Mozilla/5.0 (compatible; KnowledgeSwipe/1.0; personal research app)";

export interface RawSource extends Omit<Source, "id"> {}

async function get(url: string, ms = 7000, headers: Record<string, string> = {}): Promise<Response | null> {
  try {
    const res = await fetch(url, { headers: { "user-agent": UA, ...headers }, signal: AbortSignal.timeout(ms), redirect: "follow" });
    return res.ok ? res : null;
  } catch {
    return null;
  }
}

export function rootDomain(urlOrHost: string): string {
  let host = urlOrHost;
  try {
    host = new URL(urlOrHost).hostname;
  } catch {}
  host = host.replace(/^www\./, "").toLowerCase();
  const parts = host.split(".");
  const twoLevel = /^(co|com|org|net|gov|ac)\.[a-z]{2}$/.test(parts.slice(-2).join("."));
  return parts.slice(twoLevel ? -3 : -2).join(".");
}

export function decodeEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

export function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Cut the first n <item> blocks out of an RSS document without splitting the whole feed (saves CPU). */
function rssItems(xml: string, n: number): string[] {
  const out: string[] = [];
  let i = xml.indexOf("<item>");
  while (i !== -1 && out.length < n) {
    const j = xml.indexOf("</item>", i);
    if (j === -1) break;
    out.push(xml.slice(i + 6, j));
    i = xml.indexOf("<item>", j);
  }
  return out;
}

function tag(xml: string, name: string): string {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decodeEntities(m[1]).trim() : "";
}

function forumDomain(d: string) {
  return /reddit\.com|ycombinator\.com|pprune\.org|quora\.com|stackexchange\.com/.test(d);
}

function typeFor(domain: string, fallback: SourceType): SourceType {
  if (forumDomain(domain)) return "forum";
  if (/wikipedia\.org|britannica\.com/.test(domain)) return "reference";
  return fallback;
}

/** Google News RSS: broad multi-outlet headline coverage (links are redirects, outlet domain is given). */
export async function googleNews(query: string, lang: "en" | "de"): Promise<RawSource[]> {
  const ed = lang === "de" ? "hl=de&gl=DE&ceid=DE:de" : "hl=en-US&gl=US&ceid=US:en";
  const res = await get(`https://news.google.com/rss/search?q=${encodeURIComponent(query + " when:120d")}&${ed}`);
  if (!res) return [];
  const xml = await res.text();
  const items = rssItems(xml, 15);
  return items.map((it) => {
    const srcUrl = (it.match(/<source url="([^"]+)"/) || [])[1] || "";
    const outlet = tag(it, "source");
    let title = tag(it, "title");
    if (outlet && title.endsWith(` - ${outlet}`)) title = title.slice(0, -(outlet.length + 3));
    const domain = rootDomain(srcUrl || "news.google.com");
    return {
      title,
      url: tag(it, "link"),
      domain,
      outlet: outlet || domain,
      type: typeFor(domain, "news"),
      lang,
      date: tag(it, "pubDate"),
      excerpt: stripTags(tag(it, "description")).slice(0, 300),
      via: "google-news",
    };
  });
}

/** Bing News RSS: real article URLs are inside the click-through link. */
export async function bingNews(query: string, lang: "en" | "de"): Promise<RawSource[]> {
  const mkt = lang === "de" ? "de-DE" : "en-US";
  const res = await get(`https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss&mkt=${mkt}`);
  if (!res) return [];
  const xml = await res.text();
  return rssItems(xml, 12)
    .map((it) => {
      let url = tag(it, "link");
      try {
        const inner = new URL(url).searchParams.get("url");
        if (inner) url = inner;
      } catch {}
      const domain = rootDomain(url);
      return {
        title: tag(it, "title"),
        url,
        domain,
        outlet: tag(it, "News:Source") || domain,
        type: typeFor(domain, "news"),
        lang,
        date: tag(it, "pubDate"),
        excerpt: stripTags(tag(it, "description")).slice(0, 400),
        via: "bing-news",
      } as RawSource;
    })
    .filter((s) => s.url.startsWith("http"));
}

/** GDELT: global news index with direct article URLs, multilingual. */
export async function gdelt(query: string, lang: "en" | "de", domains: string[] = []): Promise<RawSource[]> {
  const words = query.replace(/[^\p{L}\p{N}\s-]/gu, " ").split(/\s+/).filter((w) => w.length >= 3).slice(0, 5);
  if (!words.length) return [];
  let q = words.join(" ") + ` sourcelang:${lang === "de" ? "german" : "english"}`;
  const ds = domains.slice(0, 4).map((d) => `domainis:${d}`);
  if (ds.length === 1) q += ` ${ds[0]}`;
  else if (ds.length > 1) q += ` (${ds.join(" OR ")})`;
  const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(q)}&mode=artlist&format=json&maxrecords=20&timespan=3months&sort=hybridrel`;
  const res = await get(url, 9000);
  if (!res) return [];
  try {
    const data: any = JSON.parse(await res.text());
    return (data.articles || []).map((a: any) => {
      const domain = rootDomain(a.domain || a.url);
      return {
        title: a.title,
        url: a.url,
        domain,
        outlet: a.domain || domain,
        type: typeFor(domain, "news"),
        lang: String(a.language || "").toLowerCase().startsWith("german") ? "de" : String(a.language || "").toLowerCase().startsWith("english") ? "en" : "other",
        date: a.seendate,
        excerpt: "",
        via: "gdelt",
      } as RawSource;
    });
  } catch {
    return [];
  }
}

/** Wikipedia: stable background knowledge. */
export async function wikipedia(query: string, lang: "en" | "de"): Promise<RawSource[]> {
  const base = `https://${lang}.wikipedia.org/w/api.php`;
  const s = await get(`${base}?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=2`);
  if (!s) return [];
  const data: any = await s.json().catch(() => null);
  const titles: string[] = (data?.query?.search || []).map((x: any) => x.title);
  if (!titles.length) return [];
  const e = await get(
    `${base}?action=query&prop=extracts&exintro=1&explaintext=1&exchars=2500&format=json&titles=${encodeURIComponent(titles.join("|"))}`,
  );
  if (!e) return [];
  const ed: any = await e.json().catch(() => null);
  return Object.values(ed?.query?.pages || {}).map((p: any) => ({
    title: `Wikipedia: ${p.title}`,
    url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(String(p.title).replace(/ /g, "_"))}`,
    domain: "wikipedia.org",
    outlet: "Wikipedia",
    type: "reference" as const,
    lang,
    excerpt: String(p.extract || "").slice(0, 2500),
    via: "wikipedia",
  }));
}

/** Reddit: community perspectives, never counted as corroboration. */
export async function reddit(query: string, subreddits: string[]): Promise<RawSource[]> {
  const urls = subreddits.length
    ? subreddits.slice(0, 3).map((s) => `https://www.reddit.com/r/${encodeURIComponent(s)}/search.json?q=${encodeURIComponent(query)}&restrict_sr=1&sort=top&t=year&limit=4`)
    : [`https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&sort=top&t=year&limit=6`];
  const out: RawSource[] = [];
  await Promise.all(
    urls.map(async (u) => {
      const res = await get(u, 6000);
      if (!res) return;
      const data: any = await res.json().catch(() => null);
      for (const c of data?.data?.children || []) {
        const p = c.data;
        out.push({
          title: `r/${p.subreddit}: ${p.title}`,
          url: `https://www.reddit.com${p.permalink}`,
          domain: "reddit.com",
          outlet: `r/${p.subreddit}`,
          type: "forum",
          lang: /[äöüß]/i.test(p.title) ? "de" : "en",
          date: new Date(p.created_utc * 1000).toISOString(),
          excerpt: `${p.score} upvotes, ${p.num_comments} comments. ${String(p.selftext || "").slice(0, 700)}`,
          via: "reddit",
        });
      }
    }),
  );
  return out;
}

/** Hacker News: only used for tech topics. */
export async function hackerNews(query: string): Promise<RawSource[]> {
  const res = await get(`https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=5`);
  if (!res) return [];
  const data: any = await res.json().catch(() => null);
  return (data?.hits || []).map((h: any) => ({
    title: `HN: ${h.title}`,
    url: `https://news.ycombinator.com/item?id=${h.objectID}`,
    domain: "ycombinator.com",
    outlet: "Hacker News",
    type: "forum" as const,
    lang: "en",
    date: h.created_at,
    excerpt: `${h.points} points, ${h.num_comments} comments. Links to ${h.url || "discussion"}`,
    via: "hn",
  }));
}

/** Optional: Tavily web search (free 1,000 credits/month) when TAVILY_API_KEY is set. */
export async function tavily(query: string, domains: string[] = []): Promise<RawSource[]> {
  const key = env("TAVILY_API_KEY");
  if (!key) return [];
  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ query, max_results: 8, search_depth: "basic", include_domains: domains.length ? domains : undefined }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return [];
    const data: any = await res.json();
    return (data.results || []).map((r: any) => {
      const domain = rootDomain(r.url);
      return {
        title: r.title,
        url: r.url,
        domain,
        outlet: domain,
        type: typeFor(domain, "web"),
        lang: /[äöüß]|\b(und|der|die|das)\b/i.test(r.content || "") ? "de" : "en",
        date: r.published_date,
        excerpt: String(r.content || "").slice(0, 1500),
        via: "tavily",
      } as RawSource;
    });
  } catch {
    return [];
  }
}

declare const HTMLRewriter: any;

/** Fetch an article and keep the readable paragraph text. Uses Cloudflare's native HTMLRewriter when available (cheap CPU). */
export async function articleText(url: string): Promise<string> {
  const res = await get(url, 6000, { accept: "text/html" });
  if (!res || !(res.headers.get("content-type") || "").includes("html")) return "";
  if (Number(res.headers.get("content-length") || 0) > 1_500_000) return "";
  let paras: string[] = [];
  if (typeof HTMLRewriter !== "undefined") {
    let cur = "";
    const rewritten = new HTMLRewriter()
      .on("p", {
        text(t: { text: string; lastInTextNode: boolean }) {
          cur += t.text;
          if (t.lastInTextNode) {
            paras.push(cur);
            cur = "";
          }
        },
      })
      .transform(res);
    await rewritten.arrayBuffer();
    paras = paras.map((p) => decodeEntities(p).replace(/\s+/g, " ").trim());
  } else {
    const reader = res.body?.getReader();
    if (!reader) return "";
    let html = "";
    const dec = new TextDecoder();
    while (html.length < 400_000) {
      const { done, value } = await reader.read();
      if (done) break;
      html += dec.decode(value, { stream: true });
    }
    reader.cancel().catch(() => {});
    html = html.replace(/<(script|style|noscript|nav|footer|header|aside|form)[\s\S]*?<\/\1>/gi, " ");
    paras = [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => stripTags(m[1]));
  }
  return paras
    .filter((p) => p.length > 60 && !/cookie|subscribe|newsletter|javascript|abonn/i.test(p))
    .join("\n")
    .slice(0, 3500);
}
