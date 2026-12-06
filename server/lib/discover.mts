import { llmJSON } from "./llm.mts";
import { loadTrends, markUsed, tokens } from "./trends.mts";
import { uid } from "./store.mts";
import type { AppState, Branch, TrendItem, Topic, TreeState } from "./types.mts";

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export const SEED_TOPICS: Omit<Topic, "id" | "createdAt">[] = [
  {
    title: "AI in the global power struggle",
    teaser: "Chips, export controls and AI models are becoming tools of geopolitics. Who is winning, and what does it mean for Europe and for you?",
    category: "Geopolitics",
    tags: ["AI", "geopolitics", "technology"],
    mode: "interest",
    status: "pending",
  },
  {
    title: "Pilot hiring in Germany and Europe",
    teaser: "Which airlines are hiring or freezing, what hours and ratings they ask for, and where the next wave of pilot jobs may come from.",
    category: "Aviation",
    tags: ["pilots", "jobs", "airlines"],
    mode: "interest",
    status: "pending",
  },
];

const DOMAINS =
  "science, history, geopolitics, economics, technology, nature & environment, health & medicine, psychology, philosophy, " +
  "arts & design, music, film, literature, food, sports, travel & places, law, architecture & cities, space, mathematics, " +
  "business & careers, religion & culture, languages, engineering, aviation, energy, fashion, crafts, games";

type Cand = { cid: string; mode: "explore" | "interest"; item: TrendItem };

function pick<T>(arr: T[]): T | undefined {
  return arr.length ? arr[Math.floor(Math.random() * arr.length)] : undefined;
}

/** Choose trend items for a batch: exploration spread across source kinds, interest items matched to the user's profile. */
function chooseCandidates(state: AppState, pool: TrendItem[], count: number): Cand[] {
  const known = new Set(state.topics.map((t) => norm(t.title)));
  const profile = new Set<string>();
  for (const t of state.topics.filter((x) => x.status === "liked" || x.status === "saved").slice(-60))
    for (const w of tokens(`${t.title} ${t.tags.join(" ")} ${t.category}`)) profile.add(w);
  for (const n of state.notes.slice(-20)) for (const w of tokens(n.text)) profile.add(w);
  const fresh = pool.filter((i) => !known.has(norm(i.title)));
  const explore = Math.round(count * Math.min(1, Math.max(0, state.settings.exploreRatio)));
  const taken = new Set<string>();
  const out: Cand[] = [];
  // interest: best overlap with the profile first
  const scored = fresh
    .map((i) => ({ i, s: [...tokens(i.title + " " + (i.blurb || ""))].filter((w) => profile.has(w)).length + i.score * 0.4 }))
    .filter((x) => x.s >= 1)
    .sort((a, b) => b.s - a.s);
  for (const { i } of scored) {
    if (out.length >= count - explore) break;
    taken.add(i.id);
    out.push({ cid: "c" + (out.length + 1), mode: "interest", item: i });
  }
  // explore: round-robin over source kinds, weighted by rank
  const byKind = new Map<string, TrendItem[]>();
  for (const i of fresh) if (!taken.has(i.id)) byKind.set(i.kind, [...(byKind.get(i.kind) || []), i]);
  const kinds = [...byKind.keys()].sort(() => Math.random() - 0.5);
  while (out.length < count && kinds.length) {
    for (const k of [...kinds]) {
      const list = byKind.get(k)!;
      if (!list.length) {
        kinds.splice(kinds.indexOf(k), 1);
        continue;
      }
      const top = list.sort((a, b) => b.score - a.score).slice(0, 6);
      const it = pick(top)!;
      list.splice(list.indexOf(it), 1);
      taken.add(it.id);
      out.push({ cid: "c" + (out.length + 1), mode: out.length < count - explore ? "interest" : "explore", item: it });
      if (out.length >= count) break;
    }
  }
  // the earlier interest picks keep their mode; the rest are exploration
  return out.map((c, idx) => ({ ...c, mode: idx < Math.min(count - explore, scored.length) ? "interest" : "explore" }));
}

const KIND_CATEGORY: Record<string, string> = { reddit: "Trending", wikipedia: "Most read", hn: "Tech", social: "Trending", search: "Search trends", youtube: "Video", outlet: "News" };

/** Instant fallback: show the trending item itself as a card (no AI). */
function rawTopics(cands: Cand[]): Topic[] {
  return cands.map((c) => ({
    id: uid("t_"),
    title: c.item.title.replace(/^[^:]{2,30}:\s(?=.{30,})/, "").slice(0, 90),
    teaser: (c.item.blurb || `Currently trending: ${c.item.label}`).slice(0, 240),
    category: KIND_CATEGORY[c.item.kind] || "Trending",
    tags: [],
    mode: c.mode,
    status: "pending" as const,
    createdAt: Date.now(),
    origin: { label: c.item.label, kind: c.item.kind, url: c.item.url },
  }));
}

async function trendTopics(state: AppState, cands: Cand[]): Promise<Topic[]> {
  const t = state.topics;
  const disliked = t.filter((x) => x.status === "disliked").slice(-40);
  const liked = t.filter((x) => x.status === "liked").slice(-25);
  const prompt = `Turn these currently trending items into topic cards for a "swipe to learn" general-knowledge app.
For each candidate write ONE card. Do not copy the headline: name the broader subject behind it, so the card stays
interesting beyond today's news, and let the teaser say why it is in the spotlight now. Keep the subject of the item.
Skip nothing, write exactly one card per candidate, same language as the item.

CANDIDATES:
${cands.map((c) => `[${c.cid}] (${c.mode}) "${c.item.title}"${c.item.blurb ? ` - ${c.item.blurb}` : ""} (${c.item.label})`).join("\n")}

User liked (for tone only): ${liked.map((x) => x.title).join("; ") || "nothing yet"}
Rejected (avoid similar framing): ${disliked.map((x) => x.title).join("; ") || "-"}

Return JSON: {"topics": [{"c": "c1", "title": "max 8 words", "teaser": "max 220 characters",
"category": "one broad domain", "tags": ["3 tags"]}]}`;
  const res = await llmJSON<{ topics: any[] }>({
    system: "You turn trending items into broad, intriguing learning topics. Output JSON only.",
    prompt,
    temperature: 0.7,
    maxTokens: 2500,
    fast: true,
    mock: () => ({
      topics: cands.map((c) => ({ c: c.cid, title: c.item.title.slice(0, 60), teaser: "Mock card made from a trending item.", category: "Trending", tags: ["mock"] })),
    }),
  });
  const existing = new Set(t.map((x) => norm(x.title)));
  const byCid = new Map(cands.map((c) => [c.cid, c]));
  const out: Topic[] = [];
  for (const c of res.topics || []) {
    const cand = byCid.get(String(c?.c));
    if (!cand || !c.title || existing.has(norm(c.title))) continue;
    existing.add(norm(c.title));
    out.push({
      id: uid("t_"),
      title: String(c.title).slice(0, 90),
      teaser: String(c.teaser || "").slice(0, 300),
      category: String(c.category || "General").slice(0, 40),
      tags: Array.isArray(c.tags) ? c.tags.slice(0, 4).map(String) : [],
      mode: cand.mode,
      status: "pending",
      createdAt: Date.now(),
      origin: { label: cand.item.label, kind: cand.item.kind, url: cand.item.url },
    });
  }
  await markUsed(cands.map((c) => c.item.id));
  return out;
}

export async function generateTopics(state: AppState, count = 10): Promise<Topic[]> {
  const doc = await loadTrends();
  const used = new Set(doc.used);
  const pool = doc.items.filter((i) => !used.has(i.id));
  const cands = chooseCandidates(state, pool, count);
  if (cands.length >= 4) {
    // never keep the user waiting: if the AI is slow, serve the raw trending items as cards right away
    const slow = Symbol("slow");
    const ai = trendTopics(state, cands).catch(() => [] as Topic[]);
    const first = await Promise.race([ai, new Promise<typeof slow>((r) => setTimeout(() => r(slow), 18_000))]);
    if (first !== slow && first.length >= 3) return first.sort(() => Math.random() - 0.5);
    if (first === slow) {
      await markUsed(cands.map((c) => c.item.id));
      return rawTopics(cands);
    }
  }
  return imagineTopics(state, count);
}

async function imagineTopics(state: AppState, count = 10): Promise<Topic[]> {
  const t = state.topics;
  const liked = t.filter((x) => x.status === "liked").slice(-50);
  const saved = t.filter((x) => x.status === "saved").slice(-20);
  const disliked = t.filter((x) => x.status === "disliked").slice(-60);
  const notes = state.notes.slice(-15);
  const explore = Math.round(count * Math.min(1, Math.max(0, state.settings.exploreRatio)));
  const interest = count - explore;
  const prompt = `Generate ${count} topic cards for a "swipe to learn" app.
- ${explore} cards with "mode":"explore": pure exploration across very different domains (${DOMAINS}). Deliberately
  include domains the user has NOT engaged with yet. Do not stay close to their likes.
- ${interest} cards with "mode":"interest": adjacent to what the user liked and to their quick-thought notes (one step
  sideways, not repeats). If there are notes, at least one card should directly follow a note; set "fromNoteId" then.
Make topics concrete and alive (a current development, a debate, a surprising angle), not encyclopedia headings.

User liked: ${liked.map((x) => `${x.title} [${x.category}]`).join("; ") || "nothing yet"}
Saved for later: ${saved.map((x) => x.title).join("; ") || "-"}
Rejected (never repeat these, but the domain itself is not banned): ${disliked.map((x) => x.title).join("; ") || "-"}
Quick-thought notes: ${notes.map((n) => `(${n.id}) ${n.text}`).join("; ") || "-"}
About the user: ${state.settings.aboutMe || "-"}
Already shown (do not duplicate): ${t.slice(-150).map((x) => x.title).join("; ") || "-"}

Return JSON: {"topics": [{"title": "max 8 words", "teaser": "max 220 characters hook explaining why it is interesting now",
"category": "one broad domain", "tags": ["3 tags"], "mode": "explore|interest", "fromNoteId": "note id or null"}]}`;
  const res = await llmJSON<{ topics: any[] }>({
    system: "You curate a balanced, surprising stream of topics for a curious adult. Output JSON only.",
    prompt,
    temperature: 0.95,
    maxTokens: 2500,
    fast: true,
    mock: () => ({
      topics: Array.from({ length: count }, (_, i) => ({
        title: `Mock topic ${Date.now() % 1000}-${i}`,
        teaser: "A mock topic so the interface can be tested without an AI key.",
        category: ["Science", "History", "Art", "Economics"][i % 4],
        tags: ["mock"],
        mode: i < explore ? "explore" : "interest",
      })),
    }),
  });
  const existing = new Set(t.map((x) => norm(x.title)));
  const noteIds = new Set(state.notes.map((n) => n.id));
  const out: Topic[] = [];
  for (const c of res.topics || []) {
    if (!c?.title || existing.has(norm(c.title))) continue;
    existing.add(norm(c.title));
    out.push({
      id: uid("t_"),
      title: String(c.title).slice(0, 90),
      teaser: String(c.teaser || "").slice(0, 300),
      category: String(c.category || "General").slice(0, 40),
      tags: Array.isArray(c.tags) ? c.tags.slice(0, 4).map(String) : [],
      mode: c.mode === "interest" ? "interest" : "explore",
      status: "pending",
      createdAt: Date.now(),
      origin: { label: "AI idea", kind: "ai" },
      fromNoteId: c.fromNoteId && noteIds.has(c.fromNoteId) ? c.fromNoteId : undefined,
    });
  }
  // shuffle so explore and interest cards mix
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export async function clusterTree(state: AppState): Promise<TreeState> {
  const tree = state.tree;
  const liked = state.topics.filter((x) => x.status === "liked");
  const nodes = [
    ...liked.map((x) => ({ id: x.id, kind: "topic", text: `${x.title} [${x.category}]` })),
    ...state.notes.map((n) => ({ id: n.id, kind: "note", text: n.text })),
  ];
  if (!nodes.length) return tree;
  const lockedList = Object.keys(tree.locked || {}).filter((id) => tree.assign[id]);
  const prompt = `Group these interests into a mind-map ("Tree of Knowledge").
Nodes:
${nodes.map((n) => `- ${n.id} (${n.kind}): ${n.text}`).join("\n")}

Existing branches (reuse their ids when the meaning still fits): ${JSON.stringify(tree.branches.map((b) => ({ id: b.id, label: b.label, parent: b.parent })))}
Fixed by the user (keep exactly): ${JSON.stringify(Object.fromEntries(lockedList.map((id) => [id, tree.assign[id]])))}

Rules: 3-9 top-level branches (broad areas), optional sub-branches (parent = top-level id) when a branch has 3+ nodes
that form a clear sub-theme. Max depth 2. Short labels (1-3 words). Group by real thematic similarity, connecting
notes to the topics they relate to. New branch ids must start with "b_".
Return JSON: {"branches": [{"id": "b_...", "label": "...", "parent": null or "b_..."}], "assign": {"<node id>": "<branch id>"}}`;
  const res = await llmJSON<{ branches: Branch[]; assign: Record<string, string> }>({
    system: "You organize a person's interests into a clear, intuitive mind map. Output JSON only.",
    prompt,
    temperature: 0.2,
    maxTokens: 4096,
    mock: () => {
      const cats = [...new Set(liked.map((x) => x.category))];
      const branches = cats.map((c) => ({ id: "b_" + norm(c).replace(/ /g, "_"), label: c, parent: null }));
      if (!branches.length) branches.push({ id: "b_thoughts", label: "Thoughts", parent: null });
      const assign: Record<string, string> = {};
      liked.forEach((x) => (assign[x.id] = "b_" + norm(x.category).replace(/ /g, "_")));
      state.notes.forEach((n) => (assign[n.id] = branches[0].id));
      return { branches, assign };
    },
  });
  const branches: Branch[] = [];
  const ids = new Set<string>();
  for (const b of res.branches || []) {
    if (!b?.id || ids.has(b.id)) continue;
    ids.add(b.id);
    branches.push({ id: String(b.id), label: String(b.label || "Branch").slice(0, 40), parent: b.parent ? String(b.parent) : null });
  }
  // keep manual branches and branches referenced by locked assignments
  for (const b of tree.branches) {
    if ((b.manual || lockedList.some((id) => tree.assign[id] === b.id)) && !ids.has(b.id)) {
      branches.push(b);
      ids.add(b.id);
    }
  }
  for (const b of branches) if (b.parent && (!ids.has(b.parent) || b.parent === b.id)) b.parent = null;
  // flatten anything deeper than 2 levels
  const byId = new Map(branches.map((b) => [b.id, b]));
  for (const b of branches) if (b.parent && byId.get(b.parent)?.parent) b.parent = byId.get(b.parent)!.parent;

  const assign: Record<string, string> = {};
  for (const n of nodes) {
    if (tree.locked?.[n.id] && tree.assign[n.id] && ids.has(tree.assign[n.id])) assign[n.id] = tree.assign[n.id];
    else if (res.assign?.[n.id] && ids.has(res.assign[n.id])) assign[n.id] = res.assign[n.id];
  }
  // drop empty AI branches (keep manual ones)
  const used = new Set(Object.values(assign));
  for (const b of branches) if (b.parent && used.has(b.id)) used.add(b.parent);
  const finalBranches = branches.filter((b) => used.has(b.id) || b.manual);
  return { ...tree, branches: finalBranches, assign, clusteredAt: Date.now(), clusteredCount: nodes.length };
}
