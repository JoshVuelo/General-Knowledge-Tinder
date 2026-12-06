import { handleApi } from "../server/api.mts";

interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  [k: string]: unknown;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/api/")) return handleApi(request, env as Record<string, any>);
    return env.ASSETS.fetch(request);
  },
};
