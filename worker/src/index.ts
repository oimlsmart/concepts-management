/**
 * Cloudflare Worker entry point for the G 18 term-usage registry.
 *
 * Wiring only: the HTTP surface lives in handler.ts, the D1 queries in
 * d1.ts, JSON-LD in jsonld.ts and the MCP JSON-RPC endpoint in mcp.ts.
 * Bindings come from wrangler.toml (env.DB = D1 database, optional
 * env.SITE_ORIGIN for JSON-LD @id values).
 */

import { handleFetch } from "./handler.ts";
import type { Env } from "./types.ts";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleFetch(request, env);
  },
};
