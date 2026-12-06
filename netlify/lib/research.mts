import { llmJSON, providerName } from "./llm.mts";
import { articleText, bingNews, gdelt, googleNews, hackerNews, reddit, rootDomain, tavily, wikipedia, type RawSource } from "./sources.mts";
import type { Breakdown, CoreFact, Perspective, Source, Topic } from "./types.mts";

export interface Plan {
  queries_en: string[];
  queries_de: string[];
  wiki: { lang: "en" | "de"; query: string };
  outlet_domains: string[];
  subreddits: string[];
  use_reddit: boolean;
  use_hn: boolean;
}

const PLAN_SYSTEM = `You are the research planner of a personal knowledge app. You design search queries that find
substantial, field-relevant sources. Pick sources that actually cover the field (for aviation jobs: aviation trade press,
pilot unions, airline press releases, pilot forums; for geopolitics: international newspapers, think tanks; never generic
tech or coding sites unless the topic is about software). Output JSON only.`;

export async function makePlan(topic: Topic, question?: string): Promise<Plan> {
  const prompt = `Topic: "${topic.title}" (${topic.category})
Topic description: ${topic.teaser}
${question ? `The user now wants to go deeper on: "${question}"\n` : ""}
Return JSON:
{
 "queries_en": [0-3 short English news search queries, 2-6 words each],
 "queries_de": [0-3 short German news search queries, 2-6 words each],
 "wiki": {"lang": "en" or "de", "query": "best Wikipedia search phrase for background"},
 "outlet_domains": [up to 5 domains of specialist outlets/organisations that report on exactly this field, e.g. "aerotelegraph.com"],
 "subreddits": [up to 3 subreddit names (without r/) where practitioners discuss this],
 "use_reddit": true/false (true if community experience adds perspective),
 "use_hn": true/false (true only for software/tech-industry topics)
}
Split queries between English and German according to where the best coverage of THIS topic is
(e.g. German job market -> mostly German; global AI policy -> mostly English). At least 3 queries in total.`;
  const plan = await llmJSON<Plan>({
    system: PLAN_SYSTEM,
    prompt,
    temperature: 0.2,
    maxTokens: 1024,
    mock: () => ({
      queries_en: [topic.title],
      queries_de: [],
      wiki: { lang: "en", query: topic.title },
      outlet_domains: [],
      subreddits: [],
      use_reddit: false,
      use_hn: false,
    }),
  });
  plan.queries_en = (plan.queries_en || []).filter(Boolean).slice(0, 3);
  plan.queries_de = (plan.queries_de || []).filter(Boolean).slice(0, 3);
  if (!plan.queries_en.length && !plan.queries_de.length) plan.queries_en = [question || topic.title];
  plan.outlet_domains = (plan.outlet_domains || []).map((d) => rootDomain(d)).filter(Boolean).slice(0, 5);
  plan.subreddits = (plan.subreddits || []).map((s) => s.replace(/^\/?r\//, "")).slice(0, 3);
  plan.wiki = plan.wiki?.query ? plan.wiki : { lang: "en", query: topic.title };
  return plan;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function gatherSources(plan: Plan): Promise<Source[]> {
  const en = plan.queries_en, de = plan.queries_de;
  const first = en[0] || de[0];
  const tasks: Promise<RawSource[]>[] = [];
  for (const q of en) tasks.push(googleNews(q, "en"));
  for (const q of de) tasks.push(googleNews(q, "de"));
  if (en[0]) tasks.push(bingNews(en[0], "en"));
  if (de[0]) tasks.push(bingNews(de[0], "de"));
  for (const d of plan.outlet_domains.slice(0, 3)) tasks.push(googleNews(`${first} site:${d}`, d.endsWith(".de") ? "de" : "en"));
  // GDELT asks for one request per ~5s, so run its calls in sequence.
  tasks.push(
    (async () => {
      const out: RawSource[] = [];
      if (en[0]) out.push(...(await gdelt(en[0], "en")));
      if (de[0]) {
        if (out.length || en[0]) await sleep(5200);
        out.push(...(await gdelt(de[0], "de")));
      }
      if (plan.outlet_domains.length) {
        await sleep(5200);
        out.push(...(await gdelt(first, plan.outlet_domains.some((d) => d.endsWith(".de")) ? "de" : "en", plan.outlet_domains)));
      }
      return out;
    })(),
  );
  tasks.push(wikipedia(plan.wiki.query, plan.wiki.lang));
  if (plan.use_reddit) tasks.push(reddit(first, plan.subreddits));
  if (plan.use_hn) tasks.push(hackerNews(first));
  tasks.push(tavily(first));
  if (plan.outlet_domains.length) tasks.push(tavily(first, plan.outlet_domains));

  const settled = await Promise.allSettled(tasks.map((t) => Promise.race([t, sleep(22000).then(() => [] as RawSource[])])));
  const all = settled.flatMap((r) => (r.status === "fulfilled" ? r.value : []));

  // de-duplicate: same URL, or same outlet + same headline
  const seen = new Set<string>();
  const unique: RawSource[] = [];
  for (const s of all) {
    if (!s.title) continue;
    const k1 = s.url.split("?")[0];
    const k2 = s.domain + "|" + s.title.toLowerCase().replace(/\W+/g, "").slice(0, 60);
    if (seen.has(k1) || seen.has(k2)) continue;
    seen.add(k1);
    seen.add(k2);
    unique.push(s);
  }

  // diversity: round-robin by outlet, caps per type
  const byDomain = new Map<string, RawSource[]>();
  for (const s of unique) byDomain.set(s.domain, [...(byDomain.get(s.domain) || []), s]);
  const picked: RawSource[] = [];
  const caps: Record<string, number> = { forum: 8, reference: 3, news: 34, web: 10 };
  const count: Record<string, number> = {};
  for (let round = 0; picked.length < 45 && round < 6; round++) {
    for (const list of byDomain.values()) {
      const s = list[round];
      if (!s) continue;
      if ((count[s.type] || 0) >= caps[s.type]) continue;
      count[s.type] = (count[s.type] || 0) + 1;
      picked.push(s);
      if (picked.length >= 45) break;
    }
  }

  // enrich: read full text for up to 10 directly linkable articles
  const fetchable = picked
    .filter((s) => (s.type === "news" || s.type === "web") && s.via !== "google-news" && s.excerpt.length < 800)
    .slice(0, 10);
  await Promise.allSettled(
    fetchable.map(async (s) => {
      const text = await articleText(s.url);
      if (text.length > 200) s.excerpt = text;
    }),
  );

  return picked.map((s, i) => ({ ...s, id: `S${i + 1}` }));
}

export function majorityLanguage(sources: Source[]): "en" | "de" {
  let en = 0, de = 0;
  for (const s of sources) {
    const w = s.type === "forum" ? 0.5 : s.excerpt.length > 500 ? 2 : 1;
    if (s.lang === "de") de += w;
    else if (s.lang === "en") en += w;
  }
  return de > en ? "de" : "en";
}

const SYNTH_SYSTEM = `You are a critical research editor. You build a "core of truth" only from facts that several
independent outlets report, and you clearly separate everything else as unverified perspectives. You never present a
single-source claim, an opinion or speculation as fact. You cite sources as [S#]. Output JSON only.`;

function sourceBlock(sources: Source[]): string {
  return sources
    .map((s) => `[${s.id}] (${s.type} | ${s.outlet} | ${s.domain} | ${s.lang}${s.date ? " | " + s.date.slice(0, 16) : ""}) ${s.title}\n${s.excerpt}`)
    .join("\n\n");
}

export async function synthesize(opts: {
  topic: Topic;
  sources: Source[];
  lang: "en" | "de";
  aboutMe: string;
  question?: string;
  context?: string;
}): Promise<Breakdown> {
  const { topic, sources, lang, aboutMe, question, context } = opts;
  const language = lang === "de" ? "German" : "English";
  const prompt = `${question ? `RABBIT HOLE QUESTION within the topic "${topic.title}": "${question}"` : `TOPIC: "${topic.title}" (${topic.category}) - ${topic.teaser}`}
${context ? `\nEarlier context in this topic:\n${context}\n` : ""}
Today is ${new Date().toISOString().slice(0, 10)}.
About the user (use for the personal-impact section): ${aboutMe || "an individual in Germany, curious, wants to understand the world"}

SOURCES (${sources.length}):
${sourceBlock(sources)}

Write in ${language} (the majority language of the sources) so meaning is not twisted by translation.
Return JSON:
{
 "title": "short title",
 "tldr": "2-3 sentence summary of the current state",
 ${question ? `"answer": "direct, thorough answer to the question in 2-5 short paragraphs with [S#] citations",` : ""}
 "keyPoints": [${question ? "2-4" : "4-6"} {"heading": "...", "text": "2-4 sentences, cite [S#]"}],
 "coreFacts": [{"claim": "one verifiable fact", "sources": ["S1","S7"]}]  // ONLY claims supported by 2+ sources from DIFFERENT outlets (not forums). Include every supporting source.
 "perspectives": [{"claim": "...", "sources": ["S3"], "kind": "single-source|opinion|disputed|speculation|community", "note": "why it is not verified / who holds this view"}],
 "whyItMatters": "why this is important in the bigger picture",
 "impactOnYou": "concrete ways this could affect the user as an individual",
 "timeline": [up to 6 {"date": "YYYY-MM or YYYY-MM-DD", "event": "..."}] (recent developments, empty if not applicable),
 "openQuestions": [2-4 things that remain unclear or contested],
 "rabbitHoles": [4-6 {"title": "2-5 words", "question": "a specific follow-up question worth exploring"}]
}
Rules: Prefer recent developments. Background knowledge you add without a source may appear in keyPoints but must be
phrased as general context and never as a coreFact. Forum posts (type forum) can only appear as perspectives of kind "community".
Include 4-12 coreFacts if the sources allow, and 3-8 perspectives covering different viewpoints.`;

  const raw = await llmJSON<any>({
    system: SYNTH_SYSTEM,
    prompt,
    temperature: 0.3,
    maxTokens: 8192,
    mock: () => mockBreakdown(topic, sources, question),
  });
  return verify(raw, sources, lang);
}

/** Enforce the corroboration rule in code: a core fact needs 2+ distinct non-forum outlets. */
export function verify(raw: any, sources: Source[], lang: "en" | "de"): Breakdown {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const clean = (ids: any): string[] => [...new Set<string>((Array.isArray(ids) ? ids : []).map(String).filter((i: string) => byId.has(i)))];
  const coreFacts: CoreFact[] = [];
  const perspectives: Perspective[] = [];
  for (const f of raw.coreFacts || []) {
    const ids = clean(f.sources);
    const outlets = new Set(ids.map((i) => byId.get(i)!).filter((s) => s.type !== "forum").map((s) => s.domain));
    if (outlets.size >= 2) coreFacts.push({ claim: String(f.claim), sources: ids, outlets: outlets.size });
    else if (ids.length)
      perspectives.push({
        claim: String(f.claim),
        sources: ids,
        kind: ids.every((i) => byId.get(i)!.type === "forum") ? "community" : "single-source",
        note: "Only one independent outlet found for this claim.",
      });
  }
  const kinds = ["single-source", "opinion", "disputed", "speculation", "community"];
  for (const p of raw.perspectives || []) {
    const ids = clean(p.sources);
    let kind = kinds.includes(p.kind) ? p.kind : "single-source";
    if (ids.length && ids.every((i) => byId.get(i)!.type === "forum")) kind = "community";
    perspectives.push({ claim: String(p.claim), sources: ids, kind, note: p.note ? String(p.note) : undefined });
  }
  coreFacts.sort((a, b) => b.outlets - a.outlets);
  const languages: Record<string, number> = {};
  for (const s of sources) languages[s.lang] = (languages[s.lang] || 0) + 1;
  const arr = (x: any) => (Array.isArray(x) ? x : []);
  return {
    language: lang,
    title: String(raw.title || ""),
    tldr: String(raw.tldr || ""),
    answer: raw.answer ? String(raw.answer) : undefined,
    keyPoints: arr(raw.keyPoints).map((k: any) => ({ heading: String(k.heading || ""), text: String(k.text || "") })),
    coreFacts,
    perspectives,
    whyItMatters: String(raw.whyItMatters || ""),
    impactOnYou: String(raw.impactOnYou || ""),
    timeline: arr(raw.timeline).map((t: any) => ({ date: String(t.date || ""), event: String(t.event || "") })),
    openQuestions: arr(raw.openQuestions).map(String),
    rabbitHoles: arr(raw.rabbitHoles).map((r: any) => ({ title: String(r.title || r.question || ""), question: String(r.question || r.title || "") })),
    sources,
    stats: { sources: sources.length, outlets: new Set(sources.map((s) => s.domain)).size, languages },
    generatedAt: Date.now(),
    provider: providerName(),
  };
}

function mockBreakdown(topic: Topic, sources: Source[], question?: string) {
  const ids = sources.map((s) => s.id);
  return {
    title: question || topic.title,
    tldr: `Mock summary for ${topic.title}. Configure GEMINI_API_KEY for real research.`,
    answer: question ? `Mock answer to "${question}" [S1].` : undefined,
    keyPoints: [
      { heading: "What is happening", text: "Mock key point one [S1]." },
      { heading: "Main drivers", text: "Mock key point two [S2]." },
    ],
    coreFacts: [
      { claim: "Mock fact confirmed by two outlets", sources: ids.slice(0, 2) },
      { claim: "Mock fact from only one outlet", sources: ids.slice(0, 1) },
    ],
    perspectives: [{ claim: "Some argue the opposite.", sources: ids.slice(2, 3), kind: "opinion", note: "Commentary piece" }],
    whyItMatters: "Mock: it shapes the bigger picture.",
    impactOnYou: "Mock: it could affect your plans.",
    timeline: [{ date: "2026-11", event: "Mock event" }],
    openQuestions: ["Mock open question?"],
    rabbitHoles: [
      { title: "Winners and losers", question: "Who benefits most from this development?" },
      { title: "History", question: "How did we get here?" },
    ],
  };
}

export function mockSources(): Source[] {
  return [
    { id: "S1", title: "Mock headline A", url: "https://example.com/a", domain: "example.com", outlet: "Example", type: "news", lang: "en", excerpt: "Text A", via: "mock" },
    { id: "S2", title: "Mock headline B", url: "https://example.org/b", domain: "example.org", outlet: "Example Org", type: "news", lang: "en", excerpt: "Text B", via: "mock" },
    { id: "S3", title: "Mock opinion C", url: "https://reddit.com/r/x", domain: "reddit.com", outlet: "r/x", type: "forum", lang: "en", excerpt: "Opinion", via: "mock" },
  ];
}
