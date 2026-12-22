/**
 * HTTP routing for the G 18 term-usage registry Worker.
 *
 * Routes (all GET unless noted):
 *   /healthz            JSON health probe (incl. D1 reachability)
 *   /v1/terms           search + facets (q, edition, tc, sc, language,
 *                       consistency, status, kind, limit, offset)
 *   /v1/terms/:slug     one term with its usage instances
 *   POST /mcp           minimal MCP JSON-RPC endpoint (search_g18_terms,
 *                       get_g18_term)
 *
 * `/v1/terms` and `/v1/terms/:slug` support JSON-LD content negotiation
 * via `Accept: application/ld+json` and the explicit `?format=jsonld`
 * override (`?format=json` forces the JSON envelope).
 */

import { createD1Repository } from "./d1.ts";
import { buildTermJsonLd, buildTermListJsonLd } from "./jsonld.ts";
import { handleMcpPost } from "./mcp.ts";
import { parseSearchParams, RequestValidationError } from "./query.ts";
import type { Env, TermRepository } from "./types.ts";
import openapi from "../openapi.json" with { type: "json" };
import mcpServerCard from "../mcp-server-card.json" with { type: "json" };

export const SERVICE_NAME = "g18-registry-worker";
export const SERVICE_VERSION = "0.1.0";

export const HEALTH_SCHEMA = "oiml-g18-health-api/1";
export const TERMS_SCHEMA = "oiml-g18-terms-api/1";
export const TERM_SCHEMA = "oiml-g18-term-api/1";
export const REVIEW_SCHEMA = "oiml-g18-editorial-api/1";
export const ERROR_SCHEMA = "oiml-g18-error-api/1";

export type ResponseFormat = "json" | "jsonld";

export class HttpError extends Error {
  status: number;
  code: string;
  headers?: Record<string, string>;

  constructor(status: number, code: string, message: string, headers?: Record<string, string>) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function errorBody(code: string, message: string): Record<string, unknown> {
  return { schema: ERROR_SCHEMA, error: { code, message } };
}

function parseAccept(header: string): Map<string, number> {
  const ranges = new Map<string, number>();
  for (const part of header.split(",")) {
    const bits = part.trim().split(";");
    const type = bits[0] ? bits[0].trim().toLowerCase() : "";
    if (type === "") continue;
    let q = 1;
    for (const parameter of bits.slice(1)) {
      const match = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(parameter);
      if (match) {
        const parsed = Number(match[1]);
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    const existing = ranges.get(type);
    if (existing === undefined || existing < q) ranges.set(type, q);
  }
  return ranges;
}

/**
 * Pick the response representation. `?format=` wins over `Accept`.
 * Ties between application/ld+json and application/json go to JSON-LD.
 */
export function negotiateFormat(
  acceptHeader: string | null,
  formatParam: string | null,
): ResponseFormat {
  if (formatParam !== null && formatParam.trim() !== "") {
    const value = formatParam.trim().toLowerCase();
    if (value === "jsonld" || value === "json-ld" || value === "ld+json") return "jsonld";
    if (value === "json") return "json";
    throw new HttpError(
      400,
      "invalid_request",
      `Unsupported "format" value "${formatParam}" (expected "json" or "jsonld")`,
    );
  }
  if (!acceptHeader) return "json";
  const ranges = parseAccept(acceptHeader);
  const ldQ = ranges.get("application/ld+json");
  if (ldQ === undefined || ldQ <= 0) return "json";
  const jsonQ = ranges.get("application/json") ?? ranges.get("*/*") ?? 0;
  return ldQ >= jsonQ ? "jsonld" : "json";
}

async function handleHealth(repository: TermRepository): Promise<Response> {
  const health = await repository.health();
  if (!health.ok) {
    return json(
      {
        schema: HEALTH_SCHEMA,
        status: "error",
        db: "error",
        service: SERVICE_NAME,
        version: SERVICE_VERSION,
      },
      503,
      { "cache-control": "no-store" },
    );
  }
  return json(
    {
      schema: HEALTH_SCHEMA,
      status: "ok",
      db: "ok",
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
    },
    200,
    { "cache-control": "no-store" },
  );
}

async function handleTermList(
  request: Request,
  url: URL,
  origin: string,
  repository: TermRepository,
): Promise<Response> {
  const query = parseSearchParams(url.searchParams);
  const format = negotiateFormat(request.headers.get("accept"), url.searchParams.get("format"));
  const result = await repository.search(query);
  const headers: Record<string, string> = {
    vary: "Accept",
    "cache-control": "public, max-age=300",
  };

  if (format === "jsonld") {
    const idUrl = `${url.origin}${url.pathname}`;
    const doc = buildTermListJsonLd(result, idUrl, origin);
    return new Response(JSON.stringify(doc, null, 2), {
      status: 200,
      headers: { ...headers, "content-type": "application/ld+json; charset=utf-8" },
    });
  }

  return json(
    {
      schema: TERMS_SCHEMA,
      total: result.total,
      count: result.terms.length,
      limit: result.limit,
      offset: result.offset,
      terms: result.terms,
      facets: result.facets,
    },
    200,
    headers,
  );
}

async function handleTermDetail(
  request: Request,
  url: URL,
  origin: string,
  slug: string,
  repository: TermRepository,
): Promise<Response> {
  const format = negotiateFormat(request.headers.get("accept"), url.searchParams.get("format"));
  const term = await repository.getTerm(slug);
  if (!term) {
    throw new HttpError(404, "not_found", `No G 18 term with slug "${slug}"`);
  }
  const headers: Record<string, string> = {
    vary: "Accept",
    "cache-control": "public, max-age=300",
  };

  if (format === "jsonld") {
    const doc = buildTermJsonLd(term, origin);
    return new Response(JSON.stringify(doc, null, 2), {
      status: 200,
      headers: { ...headers, "content-type": "application/ld+json; charset=utf-8" },
    });
  }

  return json({ schema: TERM_SCHEMA, term }, 200, headers);
}

function stripConceptsPrefix(pathname: string): string {
  if (pathname === "/concepts-management") return "/";
  if (pathname.startsWith("/concepts-management/")) {
    return pathname.slice("/concepts-management".length);
  }
  return pathname;
}

async function route(
  request: Request,
  env: Env,
  repository: TermRepository,
): Promise<Response> {
  const url = new URL(request.url);
  const rawPath = stripConceptsPrefix(url.pathname);
  const path = rawPath.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  const origin = (env.SITE_ORIGIN ?? url.origin).replace(/\/+$/, "");

  if (path === "/openapi.json") {
    if (method !== "GET") {
      throw new HttpError(405, "method_not_allowed", `Method ${method} not allowed for ${path}`, {
        allow: "GET",
      });
    }
    return json(openapi, 200, { "cache-control": "public, max-age=300" });
  }

  if (path === "/.well-known/mcp") {
    if (method !== "GET") {
      throw new HttpError(405, "method_not_allowed", `Method ${method} not allowed for ${path}`, {
        allow: "GET",
      });
    }
    return json(mcpServerCard, 200, { "cache-control": "public, max-age=300" });
  }

  if (path === "/healthz") {
    if (method !== "GET") {
      throw new HttpError(405, "method_not_allowed", `Method ${method} not allowed for ${path}`, {
        allow: "GET",
      });
    }
    return handleHealth(repository);
  }

  if (path === "/v1/terms") {
    if (method !== "GET") {
      throw new HttpError(405, "method_not_allowed", `Method ${method} not allowed for ${path}`, {
        allow: "GET",
      });
    }
    return handleTermList(request, url, origin, repository);
  }

  if (path.startsWith("/v1/terms/")) {
    if (method !== "GET") {
      throw new HttpError(405, "method_not_allowed", `Method ${method} not allowed for ${path}`, {
        allow: "GET",
      });
    }
    let slug: string;
    try {
      slug = decodeURIComponent(path.slice("/v1/terms/".length));
    } catch {
      throw new HttpError(400, "invalid_request", "Malformed URL-encoded term slug");
    }
    if (slug === "" || slug.includes("/")) {
      throw new HttpError(404, "not_found", `No G 18 term with slug "${slug}"`);
    }
    return handleTermDetail(request, url, origin, slug, repository);
  }

  if (path === "/v1/editorial/review") {
    if (method !== "GET") {
      throw new HttpError(405, "method_not_allowed", `Method ${method} not allowed for ${path}`, {
        allow: "GET",
      });
    }
    const params = url.searchParams;
    const parseBound = (name: string, fallback: number, min: number, max: number): number => {
      const raw = params.get(name);
      if (raw === null || raw.trim() === "") return fallback;
      const value = Number(raw);
      if (!Number.isInteger(value) || value < min || value > max) {
        throw new HttpError(400, "invalid_request", `Invalid "${name}" (expected integer ${min}-${max})`);
      }
      return value;
    };
    const priority = params.get("priority")?.trim() || undefined;
    const type = params.get("type")?.trim() || undefined;
    if (priority && !["high", "medium", "low", "info"].includes(priority)) {
      throw new HttpError(400, "invalid_request", `Invalid "priority" value "${priority}"`);
    }
    const limit = parseBound("limit", 50, 1, 200);
    const offset = parseBound("offset", 0, 0, 1000000);
    const result = await repository.editorialReview({ priority, type, limit, offset });
    return json(
      {
        schema: REVIEW_SCHEMA,
        total: result.total,
        limit: result.limit,
        offset: result.offset,
        filters: { priority: priority ?? null, type: type ?? null },
        actions: result.items,
        consistency: result.consistency,
      },
      200,
      { "cache-control": "public, max-age=300" },
    );
  }

  if (path === "/mcp") {
    if (method !== "POST") {
      throw new HttpError(405, "method_not_allowed", "MCP endpoint accepts POST only", {
        allow: "POST",
      });
    }
    return handleMcpPost(request, repository);
  }

  if ((method === "GET" || method === "HEAD") && env.PAGES_ORIGIN) {
    const first = path.split("/").filter(Boolean)[0] ?? "";
    const apiFirst = ["v1", "mcp", "healthz", "openapi.json", ".well-known"];
    if (!apiFirst.includes(first)) {
      const upstreamUrl = new URL(`${rawPath || "/"}${url.search}`, env.PAGES_ORIGIN);
      const headers = new Headers();
      const accept = request.headers.get("accept");
      if (accept) headers.set("accept", accept);
      const upstream = await fetch(upstreamUrl.toString(), { method: method === "HEAD" ? "HEAD" : "GET", headers, redirect: "manual" });
      const outHeaders = new Headers(upstream.headers);
      outHeaders.delete("content-encoding");
      outHeaders.delete("content-length");
      return new Response(method === "HEAD" ? null : upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: outHeaders });
    }
  }

  throw new HttpError(404, "not_found", `No route for ${method} ${path}`);
}

/** Worker fetch handler (exported for tests; index.ts is the Worker entry). */
export async function handleFetch(request: Request, env: Env): Promise<Response> {
  const repository = createD1Repository(env.DB);
  try {
    return await route(request, env, repository);
  } catch (err) {
    if (err instanceof HttpError) {
      return json(errorBody(err.code, err.message), err.status, err.headers);
    }
    if (err instanceof RequestValidationError) {
      return json(errorBody("invalid_request", err.message), 400);
    }
    console.error("g18-worker: unhandled error", err);
    return json(errorBody("internal", "Internal error"), 500);
  }
}
