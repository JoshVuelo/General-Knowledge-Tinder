// Local API server for development: runs the Netlify function with an in-memory store.
// Usage: LOCAL_MEMORY_STORE=1 MOCK_LLM=1 APP_PASSCODE=dev npm run dev:api
import http from "node:http";
import handler from "../netlify/functions/api.mts";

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
    const response = await handler(request, {} as any);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  })
  .listen(8788, () => console.log("API on http://localhost:8788"));
