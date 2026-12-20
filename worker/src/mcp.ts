/**
 * Minimal MCP-over-HTTP JSON-RPC handler for the G 18 registry.
 *
 * Stateless, single POST endpoint (/mcp). Supports the subset needed for
 * tool discovery and tool calls:
 *   initialize, ping, tools/list, tools/call,
 *   notifications/initialized (and other notifications/… methods).
 *
 * Tools:
 *   search_g18_terms — same filter surface as GET /v1/terms
 *   get_g18_term     — same payload as GET /v1/terms/:slug
 *
 * No session state, no SSE stream; responses are plain JSON. Protocol
 * version is pinned to 2025-03-26.
 */

import { parseSearchParams, RequestValidationError } from "./query.ts";
import type { ParamSource } from "./query.ts";
import type { TermRepository } from "./types.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_SERVER_NAME = "g18-registry-worker";
export const MCP_SERVER_VERSION = "0.1.0";

export const TERMS_API_SCHEMA = "oiml-g18-terms-api/1";
export const TERM_API_SCHEMA = "oiml-g18-term-api/1";

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
}

export const SEARCH_TOOL_NAME = "search_g18_terms";
export const GET_TOOL_NAME = "get_g18_term";

export const SEARCH_TOOL_INPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    q: {
      type: "string",
      description:
        "Free-text query matched against term names, designations, identifiers and definitions (diacritic-insensitive, all tokens must match).",
    },
    edition: {
      type: "string",
      description:
        'Edition slug, e.g. "2010", "202X" or a vocabulary edition such as "vim-2012"; a term matches if it has a usage instance in that edition.',
    },
    tc: {
      type: "string",
      description: 'Technical committee, e.g. "TC5", or a full TC/SC value such as "TC5/SC1".',
    },
    sc: {
      type: "string",
      description: 'Subcommittee, e.g. "SC1".',
    },
    language: {
      type: "string",
      description:
        'Language filter: "en"/"eng" (all G 18 terms) or "fr"/"fra" (terms whose linked VIM/VIML official concept carries French content); BCP 47 tags accepted.',
    },
    consistency: {
      type: "string",
      enum: ["ok", "partial", "ko", "pending"],
      description: "Usage-instance consistency verdict relative to the official VIM/VIML definition.",
    },
    status: {
      type: "string",
      enum: ["current", "retired", "withdrawn", "unknown"],
      description: "Usage-instance lifecycle status of the sourcing publication.",
    },
    kind: {
      type: "string",
      description: 'Term kind: "oiml_original", "defined_in_vim", "defined_in_viml".',
    },
    limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
    offset: { type: "integer", minimum: 0, default: 0 },
  },
  additionalProperties: false,
};

export const GET_TOOL_INPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    slug: {
      type: "string",
      description: 'Term slug as returned by search_g18_terms, e.g. "repeatability".',
    },
  },
  required: ["slug"],
  additionalProperties: false,
};

export const MCP_TOOLS = [
  {
    name: SEARCH_TOOL_NAME,
    description:
      "Search the G 18 term-usage registry (OIML Recommendation/Document term usage) by keyword, edition, TC/SC, language, consistency verdict and lifecycle status. Returns matching terms plus corpus-wide facets.",
    inputSchema: SEARCH_TOOL_INPUT_SCHEMA,
  },
  {
    name: GET_TOOL_NAME,
    description:
      "Fetch one G 18 term with all its usage instances (publication, edition, clause, TC/SC, definition, consistency verdict and reason, lifecycle) and links to the official VIM/VIML concept.",
    inputSchema: GET_TOOL_INPUT_SCHEMA,
  },
];

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeId(value: unknown): string | number | null {
  if (typeof value === "string" || typeof value === "number") return value;
  return null;
}

function rpcResult(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  const error: JsonRpcError = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: "2.0", id, error };
}

function toolResult(payload: unknown): Record<string, unknown> {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    isError: false,
  };
}

function toolError(message: string, data?: unknown): Record<string, unknown> {
  const payload: Record<string, unknown> = { error: "not_found", message };
  if (data !== undefined) payload.data = data;
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    isError: true,
  };
}

/** Adapt a JSON object of tool arguments to the ParamSource used by parseSearchParams. */
function argumentsToParams(args: Record<string, unknown>): ParamSource {
  return {
    get(name: string): string | null {
      const value = args[name];
      if (value === undefined || value === null) return null;
      if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
      if (typeof value === "string") return value;
      if (typeof value === "boolean") return String(value);
      return null;
    },
  };
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  repository: TermRepository,
): Promise<Record<string, unknown>> {
  if (name === SEARCH_TOOL_NAME) {
    const query = parseSearchParams(argumentsToParams(args));
    const result = await repository.search(query);
    return toolResult({
      schema: TERMS_API_SCHEMA,
      total: result.total,
      count: result.terms.length,
      limit: result.limit,
      offset: result.offset,
      terms: result.terms,
      facets: result.facets,
    });
  }

  if (name === GET_TOOL_NAME) {
    const slug = args.slug;
    if (typeof slug !== "string" || slug.trim() === "") {
      throw new RequestValidationError(`Missing required argument "slug" (string) for ${GET_TOOL_NAME}`);
    }
    const term = await repository.getTerm(slug.trim());
    if (!term) return toolError(`No G 18 term with slug "${slug}"`);
    return toolResult({ schema: TERM_API_SCHEMA, term });
  }

  throw new RequestValidationError(`Unknown tool "${name}" (expected ${SEARCH_TOOL_NAME} or ${GET_TOOL_NAME})`);
}

async function handleSingleMessage(
  item: unknown,
  repository: TermRepository,
): Promise<JsonRpcResponse | null> {
  if (!isJsonObject(item)) {
    return rpcError(null, -32600, "Invalid Request: expected a JSON-RPC 2.0 object");
  }

  const isNotification = item.id === undefined;
  const id = normalizeId(item.id);
  const method = typeof item.method === "string" ? item.method : null;

  if (item.jsonrpc !== "2.0" || method === null) {
    if (isNotification) return null;
    return rpcError(id, -32600, 'Invalid Request: expected jsonrpc "2.0" and a string method');
  }

  // JSON-RPC notifications and MCP notifications/* get no response body.
  if (isNotification || method.startsWith("notifications/")) return null;

  switch (method) {
    case "initialize": {
      return rpcResult(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
      });
    }

    case "ping":
      return rpcResult(id, {});

    case "tools/list":
      return rpcResult(id, { tools: MCP_TOOLS });

    case "tools/call": {
      const params = isJsonObject(item.params) ? item.params : {};
      const name = typeof params.name === "string" ? params.name : null;
      if (name === null) {
        return rpcError(id, -32602, "Invalid params: tools/call requires a string name");
      }
      if (name !== SEARCH_TOOL_NAME && name !== GET_TOOL_NAME) {
        return rpcError(id, -32602, `Invalid params: unknown tool "${name}"`);
      }
      const args = isJsonObject(params.arguments) ? params.arguments : {};
      try {
        const result = await callTool(name, args, repository);
        return rpcResult(id, result);
      } catch (err) {
        if (err instanceof RequestValidationError) {
          return rpcError(id, -32602, `Invalid params: ${err.message}`);
        }
        const message = err instanceof Error ? err.message : String(err);
        return rpcError(id, -32603, "Internal error during tool execution", { message });
      }
    }

    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

/**
 * Handle a parsed JSON-RPC payload (single message or batch).
 * Returns null when the payload only contained notifications.
 */
export async function handleJsonRpc(
  payload: unknown,
  repository: TermRepository,
): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return rpcError(null, -32600, "Invalid Request: empty batch");
    }
    const responses: JsonRpcResponse[] = [];
    for (const item of payload) {
      const response = await handleSingleMessage(item, repository);
      if (response) responses.push(response);
    }
    return responses.length > 0 ? responses : null;
  }
  return handleSingleMessage(payload, repository);
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/** HTTP POST /mcp entry point. */
export async function handleMcpPost(request: Request, repository: TermRepository): Promise<Response> {
  let payload: unknown;
  try {
    payload = JSON.parse(await request.text());
  } catch {
    return jsonResponse(
      rpcError(null, -32700, "Parse error: request body is not valid JSON"),
      400,
    );
  }

  const response = await handleJsonRpc(payload, repository);
  if (response === null) {
    // Notification only: MCP Streamable HTTP accepts with 202 and no body.
    return new Response(null, { status: 202 });
  }
  return jsonResponse(response, 200);
}
