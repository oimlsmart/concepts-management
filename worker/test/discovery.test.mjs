import test from "node:test";
import assert from "node:assert/strict";
import { createFixtureEnv, fetchJson, fetchWorker, postJson } from "./helpers.mjs";
import {
  GET_TOOL_NAME,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  SEARCH_TOOL_NAME,
} from "../src/mcp.ts";
import openapi from "../openapi.json" with { type: "json" };
import mcpServerCard from "../mcp-server-card.json" with { type: "json" };

const env = createFixtureEnv();

function collectRefs(node, out = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, out);
  } else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") out.push(value);
      else collectRefs(value, out);
    }
  }
  return out;
}

function resolvePointer(doc, pointer) {
  return pointer
    .replace(/^#\//, "")
    .split("/")
    .reduce((node, part) => node?.[part], doc);
}

test("openapi.json is an OpenAPI 3.1 document covering every worker route", () => {
  assert.equal(openapi.openapi, "3.1.0");
  assert.ok(openapi.info.title);
  assert.ok(openapi.info.version);
  const paths = Object.keys(openapi.paths);
  for (const path of [
    "/healthz",
    "/v1/terms",
    "/v1/terms/{slug}",
    "/mcp",
    "/openapi.json",
    "/.well-known/mcp",
  ]) {
    assert.ok(paths.includes(path), `missing path ${path}`);
  }
  for (const ref of collectRefs(openapi)) {
    assert.ok(ref.startsWith("#/"), `unexpected external $ref ${ref}`);
    assert.ok(resolvePointer(openapi, ref) !== undefined, `unresolved $ref ${ref}`);
  }
});

test("GET /openapi.json serves the OpenAPI document", async () => {
  const { response, body } = await fetchJson(env, "/openapi.json");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.deepEqual(body, openapi);
  const post = await fetchWorker(env, "/openapi.json", { method: "POST" });
  assert.equal(post.status, 405);
});

test("GET /.well-known/mcp serves the MCP server card matching tools/list", async () => {
  const { response, body } = await fetchJson(env, "/.well-known/mcp");
  assert.equal(response.status, 200);
  assert.deepEqual(body, mcpServerCard);
  assert.equal(mcpServerCard.endpoint, "/mcp");
  assert.equal(mcpServerCard.name, MCP_SERVER_NAME);
  assert.equal(mcpServerCard.version, MCP_SERVER_VERSION);
  assert.deepEqual(mcpServerCard.protocol_versions, [MCP_PROTOCOL_VERSION]);
  assert.deepEqual(mcpServerCard.tools, [SEARCH_TOOL_NAME, GET_TOOL_NAME]);
  const rpc = await postJson(env, "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const rpcBody = await rpc.json();
  assert.deepEqual(
    rpcBody.result.tools.map((tool) => tool.name),
    mcpServerCard.tools,
  );
});
