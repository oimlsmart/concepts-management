import test from "node:test";
import assert from "node:assert/strict";
import { createFixtureEnv, postJson } from "./helpers.mjs";

const env = createFixtureEnv();

async function rpc(body) {
  const response = await postJson(env, "/mcp", body);
  const text = await response.text();
  return { response, body: text === "" ? null : JSON.parse(text) };
}

test("POST /mcp initialize returns server capabilities and protocol version", async () => {
  const { response, body } = await rpc({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(body.jsonrpc, "2.0");
  assert.equal(body.id, 1);
  assert.equal(body.result.protocolVersion, "2025-03-26");
  assert.deepEqual(body.result.capabilities, { tools: { listChanged: false } });
  assert.equal(body.result.serverInfo.name, "g18-registry-worker");
  assert.equal(body.result.serverInfo.version, "0.1.0");
});

test("POST /mcp notifications/initialized returns 202 with no body", async () => {
  const response = await postJson(env, "/mcp", {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.equal(response.status, 202);
  assert.equal(await response.text(), "");
});

test("POST /mcp ping returns an empty result", async () => {
  const { body } = await rpc({ jsonrpc: "2.0", id: "p1", method: "ping" });
  assert.equal(body.id, "p1");
  assert.deepEqual(body.result, {});
});

test("POST /mcp tools/list exposes search_g18_terms and get_g18_term with input schemas", async () => {
  const { response, body } = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal(response.status, 200);
  const tools = body.result.tools;
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["search_g18_terms", "get_g18_term"],
  );
  const searchTool = tools[0];
  assert.equal(searchTool.inputSchema.type, "object");
  for (const property of ["q", "edition", "tc", "sc", "language", "consistency", "status", "limit", "offset"]) {
    assert.ok(property in searchTool.inputSchema.properties, property);
  }
  assert.deepEqual(searchTool.inputSchema.properties.consistency.enum, ["ok", "partial", "ko", "pending"]);
  assert.equal(searchTool.inputSchema.additionalProperties, false);
  const getTool = tools[1];
  assert.deepEqual(getTool.inputSchema.required, ["slug"]);
  assert.equal(getTool.inputSchema.properties.slug.type, "string");
});

test("tools/call search_g18_terms filters and returns the terms API envelope as text JSON", async () => {
  const { body } = await rpc({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "search_g18_terms", arguments: { q: "repeat" } },
  });
  assert.equal(body.result.isError, false);
  assert.equal(body.result.content.length, 1);
  assert.equal(body.result.content[0].type, "text");
  const payload = JSON.parse(body.result.content[0].text);
  assert.equal(payload.schema, "oiml-g18-terms-api/1");
  assert.equal(payload.total, 1);
  assert.equal(payload.terms[0].slug, "repeatability");
  assert.equal(payload.facets.language.fra, 2);
});

test("tools/call search_g18_terms supports edition/consistency/limit arguments", async () => {
  const { body } = await rpc({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: {
      name: "search_g18_terms",
      arguments: { edition: "2010", consistency: "ok", limit: 1 },
    },
  });
  const payload = JSON.parse(body.result.content[0].text);
  assert.equal(payload.total, 2); // repeatability (2010, ok), biml-bureau (2010, ok)
  assert.equal(payload.count, 1);
  assert.equal(payload.limit, 1);
  assert.deepEqual(payload.terms.map((term) => term.slug), ["biml-bureau"]);
});

test("tools/call get_g18_term returns the full term with usage instances", async () => {
  const { body } = await rpc({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "get_g18_term", arguments: { slug: "type-approval" } },
  });
  assert.equal(body.result.isError, false);
  const payload = JSON.parse(body.result.content[0].text);
  assert.equal(payload.schema, "oiml-g18-term-api/1");
  assert.equal(payload.term.slug, "type-approval");
  assert.equal(payload.term.usage_instances.length, 2);
  assert.equal(payload.term.usage_instances[0].consistency, "ko");
});

test("tools/call get_g18_term reports unknown slugs as a tool error (isError true)", async () => {
  const { body } = await rpc({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { name: "get_g18_term", arguments: { slug: "nope" } },
  });
  assert.equal(body.result.isError, true);
  const payload = JSON.parse(body.result.content[0].text);
  assert.equal(payload.error, "not_found");
});

test("tools/call validates arguments and tool names with JSON-RPC -32602", async () => {
  const badLimit = await rpc({
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name: "search_g18_terms", arguments: { limit: 0 } },
  });
  assert.equal(badLimit.body.error.code, -32602);

  const missingSlug = await rpc({
    jsonrpc: "2.0",
    id: 8,
    method: "tools/call",
    params: { name: "get_g18_term", arguments: {} },
  });
  assert.equal(missingSlug.body.error.code, -32602);

  const unknownTool = await rpc({
    jsonrpc: "2.0",
    id: 9,
    method: "tools/call",
    params: { name: "drop_tables", arguments: {} },
  });
  assert.equal(unknownTool.body.error.code, -32602);
});

test("unknown methods return -32601; invalid requests return -32600", async () => {
  const unknown = await rpc({ jsonrpc: "2.0", id: 10, method: "resources/list" });
  assert.equal(unknown.body.error.code, -32601);
  assert.equal(unknown.body.id, 10);

  const badVersion = await rpc({ jsonrpc: "1.0", id: 11, method: "ping" });
  assert.equal(badVersion.body.error.code, -32600);

  // Send a valid JSON value that is not a JSON-RPC object.
  const notObject = await rpc(JSON.stringify("just a string"));
  assert.equal(notObject.body.error.code, -32600);
});

test("invalid JSON returns HTTP 400 with -32700 parse error", async () => {
  const { response, body } = await rpc("{not json");
  assert.equal(response.status, 400);
  assert.equal(body.error.code, -32700);
  assert.equal(body.id, null);
});

test("JSON-RPC batches return one response per request and skip notifications", async () => {
  const { body } = await rpc([
    { jsonrpc: "2.0", id: 12, method: "ping" },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 13, method: "tools/list" },
  ]);
  assert.equal(Array.isArray(body), true);
  assert.equal(body.length, 2);
  assert.deepEqual(body.map((item) => item.id), [12, 13]);
});

test("a tools/call notification (no id) is accepted with 202 and no body", async () => {
  const response = await postJson(env, "/mcp", {
    jsonrpc: "2.0",
    method: "tools/call",
    params: { name: "get_g18_term", arguments: { slug: "repeatability" } },
  });
  assert.equal(response.status, 202);
  assert.equal(await response.text(), "");
});
