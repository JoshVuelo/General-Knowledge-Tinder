# Knowledge Swipe (General Knowledge Tinder)

A personal, phone-installable web app (PWA) that shows you random topics to swipe on, researches the ones you like
across many independent sources, lets you go down rabbit holes in a chat, and maps everything into a
**Tree of Knowledge** that will later seed a personal news feed.

## Features
- **Swipe deck**: right = dive in, left = never show again, up / 🔖 = save for later, undo for slips.
  Mix of pure exploration and "for you" cards, adjustable in Settings (default 50/50).
- **Quick thoughts (💡)**: jot down an idea anywhere. Notes steer future topics and become nodes in the tree.
- **Breakdowns**: for every liked topic the server
  1. plans field-specific queries (EN/DE) and specialist outlets,
  2. gathers sources from Google News, Bing News, GDELT, Wikipedia, Reddit / Hacker News (when relevant) and optional Tavily,
  3. reads article text where available,
  4. has the AI write a breakdown in the majority language of the sources.
  A claim is only shown as **Core of truth** if 2+ independent, non-forum outlets support it; this rule is enforced in
  code (`netlify/lib/research.mts#verify`). Everything else is shown as **Other perspectives**, labeled
  single-source / opinion / disputed / speculation / community.
- **Rabbit-hole chat**: every question runs its own source check and becomes a branch in the tree.
- **Tree of Knowledge**: AI groups liked topics and notes into branches; drag nodes onto branches to re-file them,
  drag branches to rearrange. Your manual moves are kept when the AI regroups.

## Stack
Vite + React (PWA) · one Cloudflare Worker (`worker/index.ts`) serving the API (`server/api.mts`) and the built app ·
Cloudflare D1 (SQLite) for storage · Gemini free tier (default) or Claude (optional) for AI. All on Cloudflare's free plan.

## Deploy (Cloudflare, free)
1. Cloudflare dashboard → **Workers & Pages** → **Create** → **Import a repository** → this repo, branch `claude/project-thread-67smn1`.
   Build command `npm run build`, deploy command `npx wrangler deploy` (the D1 database `knowledge-swipe-db` is already referenced in `wrangler.jsonc`).
2. Project → **Settings → Variables and secrets**: add `GEMINI_API_KEY` (free at https://aistudio.google.com/apikey).
3. Open the `*.workers.dev` URL on your phone → Add to Home Screen.

## Environment variables
| Name | Required | Notes |
|---|---|---|
| `GEMINI_API_KEY` | yes (unless Claude) | Free at https://aistudio.google.com/apikey |
| `GEMINI_MODEL` | no | Pin a model; default discovers the models your key can call and falls back across them. |
| `ANTHROPIC_API_KEY` + `AI_PROVIDER=anthropic` | no | Use Claude instead of Gemini (paid, higher quality). |
| `ANTHROPIC_MODEL` | no | Default `claude-sonnet-5-5`. |
| `TAVILY_API_KEY` | no | Adds general web search (free 1,000 searches/month). |
| `APP_PASSCODE` | no | Optional passcode screen. Unset = app opens directly. |

## Local development
```bash
npm install
LOCAL_MEMORY_STORE=1 MOCK_LLM=1 npm run dev:api   # API on :8788, fake AI, in-memory store
npm run dev                                        # UI on :5173
npm run dev:worker -- --var MOCK_LLM:1             # the real Worker + local D1 on :8787
```
Drop `MOCK_LLM=1` and set `GEMINI_API_KEY` to use real AI locally.
