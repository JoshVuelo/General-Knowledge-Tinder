// Local API server for development: runs the API handler with an in-memory store.
// Usage: LOCAL_MEMORY_STORE=1 MOCK_LLM=1 npm run dev:api
import http from "node:http";
import { handleApi } from "../server/api.mts";

http
  .createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request(`http://localhost${req.url}`, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
    });
    const response = await handleApi(request, process.env as Record<string, any>);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  })
  .listen(8788, () => console.log("API on http://localhost:8788"));
