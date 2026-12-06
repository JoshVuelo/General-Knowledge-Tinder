export type Decision = "pending" | "liked" | "disliked" | "saved";

export interface Topic {
  id: string;
  title: string;
  teaser: string;
  category: string;
  tags: string[];
  mode: "explore" | "interest";
  status: Decision;
  createdAt: number;
  decidedAt?: number;
  /** Optional link to the note that inspired this topic */
  fromNoteId?: string;
  /** Where the idea came from, e.g. "Trending on r/worldnews" */
  origin?: { label: string; kind: string; url?: string };
}

export interface TrendItem {
  id: string;
  title: string;
  blurb?: string;
  label: string;
  kind: "reddit" | "wikipedia" | "news" | "hn" | "social" | "search" | "youtube" | "outlet";
  lang: "en" | "de";
  url?: string;
  score: number; // 0..1 rank within its source
  at: number;
}

export interface TrendsDoc {
  items: TrendItem[];
  used: string[];
  parts: Record<string, number>;
  sources: Record<string, number>;
  updatedAt: number;
}

export interface Note {
  id: string;
  text: string;
  createdAt: number;
  topicId?: string;
}

export interface Question {
  id: string;
  topicId: string;
  text: string;
  createdAt: number;
}

export interface Branch {
  id: string;
  label: string;
  parent: string | null;
  manual?: boolean;
}

export interface TreeState {
  branches: Branch[];
  /** node id (topic/note) -> branch id */
  assign: Record<string, string>;
  /** assignments the user made by dragging; AI regrouping keeps them */
  locked: Record<string, true>;
  positions: Record<string, { x: number; y: number }>;
  clusteredAt?: number;
  clusteredCount?: number;
}

export interface Settings {
  exploreRatio: number; // 0..1 share of pure exploration cards
  aboutMe: string;
}

export interface AppState {
  topics: Topic[];
  notes: Note[];
  questions: Question[];
  settings: Settings;
  tree: TreeState;
}

export type SourceType = "news" | "reference" | "web" | "forum";

export interface Source {
  id: string; // S1, S2 ...
  title: string;
  url: string;
  domain: string;
  outlet: string;
  type: SourceType;
  lang: string; // en | de | other
  date?: string;
  excerpt: string;
  via: string; // which collector found it
}

export interface CoreFact {
  claim: string;
  sources: string[];
  outlets: number;
}

export interface Perspective {
  claim: string;
  sources: string[];
  kind: "single-source" | "opinion" | "disputed" | "speculation" | "community";
  note?: string;
}

export interface Breakdown {
  language: "en" | "de";
  title: string;
  tldr: string;
  answer?: string;
  keyPoints: { heading: string; text: string }[];
  coreFacts: CoreFact[];
  perspectives: Perspective[];
  whyItMatters: string;
  impactOnYou: string;
  timeline: { date: string; event: string }[];
  openQuestions: string[];
  rabbitHoles: { title: string; question: string }[];
  sources: Source[];
  stats: { sources: number; outlets: number; languages: Record<string, number> };
  generatedAt: number;
  provider: string;
}

export interface ResearchRecord {
  status: "gathering" | "synthesizing" | "done" | "error";
  updatedAt: number;
  error?: string;
  jobId?: string;
  result?: Breakdown;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: number;
  status?: "gathering" | "synthesizing" | "done" | "error";
  error?: string;
  jobId?: string;
  result?: Breakdown;
}

export interface Job {
  id: string;
  kind: "topic" | "chat";
  topicId: string;
  msgId?: string;
  question?: string;
  createdAt: number;
  sources: Source[];
  lang: "en" | "de";
  plan: unknown;
}
