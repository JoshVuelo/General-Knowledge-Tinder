import { handleApi, runScheduled } from "../server/api.mts";

interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  [k: string]: unknown;
}

// Keep in sync with "triggers.crons" in wrangler.jsonc: each trigger collects one part of the trend sources.
const CRONS = ["0 4 * * *", "4 4 * * *", "8 4 * * *", "12 4 * * *"];

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/api/")) return handleApi(request, env as Record<string, any>);
    return env.ASSETS.fetch(request);
  },
  async scheduled(event: { cron: string }, env: Env): Promise<void> {
    await runScheduled(event.cron, CRONS, env as Record<string, any>);
  },
};
