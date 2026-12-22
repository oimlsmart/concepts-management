import test from "node:test";
import assert from "node:assert/strict";
import { fetchJson, fetchWorker, createFixtureEnv } from "./helpers.mjs";
import { FIXTURE_FACETS, FIXTURE_SORTED_SLUGS } from "./fixtures.mjs";

const env = createFixtureEnv();

function slugs(body) {
  return body.terms.map((term) => term.slug);
}

test("GET /healthz reports ok with a reachable D1 binding", async () => {
  const { response, body } = await fetchJson(env, "/healthz");
  assert.equal(response.status, 200);
  assert.equal(body.schema, "oiml-g18-health-api/1");
  assert.equal(body.status, "ok");
  assert.equal(body.db, "ok");
  assert.equal(body.service, "g18-registry-worker");
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("GET /healthz reports 503 when the DB is unreachable", async () => {
  const brokenEnv = {
    DB: {
      prepare() {
        throw new Error("D1 unavailable");
      },
    },
  };
  const { response, body } = await fetchJson(brokenEnv, "/healthz");
  assert.equal(response.status, 503);
  assert.equal(body.status, "error");
  assert.equal(body.db, "error");
});

test("GET /v1/terms returns the corpus envelope, default order and corpus-wide facets", async () => {
  const { response, body } = await fetchJson(env, "/v1/terms");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.match(response.headers.get("vary"), /Accept/);
  assert.equal(body.schema, "oiml-g18-terms-api/1");
  assert.equal(body.total, 7);
  assert.equal(body.count, 7);
  assert.equal(body.limit, 50);
  assert.equal(body.offset, 0);
  assert.deepEqual(slugs(body), FIXTURE_SORTED_SLUGS);
  assert.deepEqual(body.facets, FIXTURE_FACETS);
});

test("GET /v1/terms supports limit/offset pagination with stable total", async () => {
  const { body } = await fetchJson(env, "/v1/terms?limit=2&offset=2");
  assert.equal(body.total, 7);
  assert.equal(body.count, 2);
  assert.equal(body.limit, 2);
  assert.equal(body.offset, 2);
  assert.deepEqual(slugs(body), ["biml-bureau", "repeatability"]);
});

test("GET /v1/terms?limit=9999 clamps to 200", async () => {
  const { body } = await fetchJson(env, "/v1/terms?limit=9999");
  assert.equal(body.limit, 200);
  assert.equal(body.total, 7);
});

test("GET /v1/terms filters by edition (case-insensitive 202x)", async () => {
  const upper = await fetchJson(env, "/v1/terms?edition=2010");
  assert.deepEqual(slugs(upper.body), [
    "absolute-error",
    "biml-bureau",
    "repeatability",
    "type-approval",
    "withdrawn-gauge",
  ]);
  const lower = await fetchJson(env, "/v1/terms?edition=202x");
  assert.deepEqual(slugs(lower.body), [
    "absolute-error",
    "external-acceptance",
    "repeatability",
    "systeme-international",
    "type-approval",
  ]);
  assert.deepEqual(upper.body.facets, FIXTURE_FACETS, "facets stay corpus-wide");
});

test("GET /v1/terms filters by tc, sc, combined tc/sc and both together", async () => {
  const tc5 = await fetchJson(env, "/v1/terms?tc=TC5");
  assert.deepEqual(slugs(tc5.body), ["repeatability"]);

  const combined = await fetchJson(env, "/v1/terms?tc=tc5%2Fsc1");
  assert.deepEqual(slugs(combined.body), ["repeatability"]);

  const sc1 = await fetchJson(env, "/v1/terms?sc=SC1");
  assert.deepEqual(slugs(sc1.body), ["repeatability", "type-approval"]);

  const both = await fetchJson(env, "/v1/terms?tc=TC3&sc=SC1");
  assert.deepEqual(slugs(both.body), ["type-approval"]);

  const biml = await fetchJson(env, "/v1/terms?tc=BIML");
  assert.deepEqual(slugs(biml.body), ["biml-bureau"]);
});

test("GET /v1/terms filters by consistency and status lifecycle", async () => {
  const ko = await fetchJson(env, "/v1/terms?consistency=ko");
  assert.deepEqual(slugs(ko.body), ["absolute-error", "type-approval"]);

  const pending = await fetchJson(env, "/v1/terms?consistency=pending");
  assert.deepEqual(slugs(pending.body), [
    "external-acceptance",
    "repeatability",
    "systeme-international",
    "type-approval",
    "withdrawn-gauge",
  ]);

  const withdrawn = await fetchJson(env, "/v1/terms?status=withdrawn");
  assert.deepEqual(slugs(withdrawn.body), ["withdrawn-gauge"]);

  const unknown = await fetchJson(env, "/v1/terms?status=unknown");
  assert.deepEqual(slugs(unknown.body), ["external-acceptance"]);
});

test("instance-level filters must be satisfied by the same usage instance", async () => {
  // repeatability has a partial instance in 202X and an ok instance in 2010.
  const partial202x = await fetchJson(env, "/v1/terms?edition=202X&consistency=partial");
  assert.deepEqual(slugs(partial202x.body), ["absolute-error", "repeatability"]);

  const partial2010 = await fetchJson(env, "/v1/terms?edition=2010&consistency=partial");
  assert.equal(partial2010.body.total, 0);
  assert.deepEqual(partial2010.body.terms, []);
});

test("GET /v1/terms filters by language and kind", async () => {
  for (const language of ["fr", "fra", "fr-CA"]) {
    const { body } = await fetchJson(env, `/v1/terms?language=${language}`);
    assert.deepEqual(slugs(body), ["repeatability", "type-approval"], language);
  }
  const eng = await fetchJson(env, "/v1/terms?language=eng");
  assert.equal(eng.body.total, 7);
  const de = await fetchJson(env, "/v1/terms?language=de");
  assert.equal(de.body.total, 0);

  const vim = await fetchJson(env, "/v1/terms?kind=defined_in_vim");
  assert.deepEqual(slugs(vim.body), ["absolute-error", "repeatability"]);
});

test("GET /v1/terms q is diacritic-insensitive, tokenized (AND), and searches definitions", async () => {
  const repeat = await fetchJson(env, "/v1/terms?q=repeat");
  assert.deepEqual(slugs(repeat.body), ["repeatability"]);

  const accented = await fetchJson(env, "/v1/terms?q=Syst%C3%A8me");
  assert.deepEqual(slugs(accented.body), ["systeme-international"]);

  const apostrophe = await fetchJson(env, "/v1/terms?q=o%27brien");
  assert.deepEqual(slugs(apostrophe.body), ["repeatability"]);

  const multi = await fetchJson(env, "/v1/terms?q=measurement%20precision");
  assert.deepEqual(slugs(multi.body), ["repeatability"]);

  const likeMeta = await fetchJson(env, "/v1/terms?q=%25");
  assert.equal(likeMeta.body.total, 0);
});

test("GET /v1/terms rejects invalid parameters with the error envelope", async () => {
  for (const path of [
    "/v1/terms?limit=0",
    "/v1/terms?limit=abc",
    "/v1/terms?offset=-1",
    "/v1/terms?consistency=verified",
    "/v1/terms?status=historic",
    "/v1/terms?format=bogus",
  ]) {
    const { response, body } = await fetchJson(env, path);
    assert.equal(response.status, 400, path);
    assert.equal(body.schema, "oiml-g18-error-api/1");
    assert.equal(body.error.code, "invalid_request");
  }
});

test("GET /v1/terms/:slug returns the full term with ordered usage instances", async () => {
  const { response, body } = await fetchJson(env, "/v1/terms/repeatability");
  assert.equal(response.status, 200);
  assert.equal(body.schema, "oiml-g18-term-api/1");
  const term = body.term;
  assert.equal(term.slug, "repeatability");
  assert.equal(term.name, "repeatability");
  assert.equal(term.kind, "defined_in_vim");
  assert.deepEqual(term.languages, ["eng", "fra"]);
  assert.equal(term.official_concept.id, "5.27");
  assert.equal(term.usage_instances.length, 3);
  assert.deepEqual(
    term.usage_instances.map((instance) => instance.id),
    ["repeatability#0", "repeatability#1", "repeatability#2"],
  );
  assert.equal(term.usage_instances[0].clause, "4.2");
  assert.equal(term.usage_instances[0].consistency, "partial");
  assert.equal(term.usage_instances[0].consistency_reason, "Adds the qualifier 'repeatability'.");
  assert.equal(term.usage_instances[1].tc_sc, "TC5/SC1");
  assert.equal(term.usage_instances[2].edition, "vim-1993");
});

test("GET /v1/terms/:slug 404s for unknown slugs", async () => {
  const { response, body } = await fetchJson(env, "/v1/terms/does-not-exist");
  assert.equal(response.status, 404);
  assert.equal(body.schema, "oiml-g18-error-api/1");
  assert.equal(body.error.code, "not_found");
});

test("trailing slashes are tolerated on API routes", async () => {
  const list = await fetchJson(env, "/v1/terms/");
  assert.equal(list.response.status, 200);
  assert.equal(list.body.total, 7);
  const detail = await fetchJson(env, "/v1/terms/repeatability/");
  assert.equal(detail.response.status, 200);
  assert.equal(detail.body.term.slug, "repeatability");
});

test("JSON-LD content negotiation on GET /v1/terms/:slug", async () => {
  const { response, body } = await fetchJson(env, "/v1/terms/repeatability", {
    headers: { accept: "application/ld+json" },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/ld+json; charset=utf-8");
  assert.match(response.headers.get("vary"), /Accept/);
  assert.equal(body["@context"].skos, "http://www.w3.org/2004/02/skos/core#");
  assert.equal(body["@type"], "skos:Concept");
  assert.equal(body["@id"], "http://localhost:8787/v1/terms/repeatability");
  assert.equal(body["dcterms:identifier"], "d22-1991-14");
  assert.deepEqual(body["skos:prefLabel"], [{ "@value": "repeatability", "@language": "en" }]);
  assert.deepEqual(body["skos:altLabel"], [{ "@value": "Repeatability", "@language": "en" }]);
  assert.equal(body["skos:definition"][0]["@value"].startsWith("ability of a measuring instrument"), true);
  assert.equal(body["g18:officialConcept"]["@id"].endsWith("/concept/5.27"), true);
  assert.deepEqual(body["g18:edition"], ["2010", "202X", "vim-1993"]);
  assert.equal(body["g18:alignmentStatus"], "fuzzy");
  assert.equal(body["g18:alignmentCase"], 3);
  assert.equal(body["g18:usageInstance"].length, 3);
  const first = body["g18:usageInstance"][0];
  assert.equal(first["@type"], "g18:UsageInstance");
  assert.equal(first["g18:publication"], "OIML R 76-1:2006");
  assert.equal(first["g18:clause"], "4.2");
  assert.equal(first["g18:tcSc"], "TC8/SC7");
  assert.equal(first["g18:consistency"], "partial");
  assert.equal(first["g18:consistencyReason"], "Adds the qualifier 'repeatability'.");
  assert.equal(first["g18:lifecycle"], "current");
});

test("JSON-LD exposes abbreviations as g18:abbreviation", async () => {
  const { body } = await fetchJson(env, "/v1/terms/type-approval?format=jsonld");
  assert.deepEqual(body["g18:abbreviation"], ["TA"]);
});

test("JSON-LD content negotiation on GET /v1/terms (ItemList)", async () => {
  const { response, body } = await fetchJson(env, "/v1/terms?limit=2&offset=1", {
    headers: { accept: "application/ld+json" },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/ld+json; charset=utf-8");
  assert.equal(body["@type"], "schema:ItemList");
  assert.equal(body["schema:numberOfItems"], 7);
  assert.equal(body["schema:itemListElement"].length, 2);
  assert.equal(body["schema:itemListElement"][0]["schema:position"], 2);
  assert.equal(body["schema:itemListElement"][0].item["@id"], "http://localhost:8787/v1/terms/external-acceptance");
  assert.equal(body["schema:itemListElement"][0].item["@type"], "skos:Concept");
});

test("Accept header weight and ?format= determine the representation", async () => {
  const jsonPreferred = await fetchWorker(env, "/v1/terms/repeatability", {
    headers: { accept: "application/ld+json;q=0.1, application/json;q=0.9" },
  });
  assert.equal(jsonPreferred.headers.get("content-type"), "application/json; charset=utf-8");

  const tie = await fetchWorker(env, "/v1/terms/repeatability", {
    headers: { accept: "application/ld+json;q=0.5, application/json;q=0.5" },
  });
  assert.equal(tie.headers.get("content-type"), "application/ld+json; charset=utf-8");

  const noHeader = await fetchWorker(env, "/v1/terms/repeatability");
  assert.equal(noHeader.headers.get("content-type"), "application/json; charset=utf-8");

  const wildcard = await fetchWorker(env, "/v1/terms/repeatability", {
    headers: { accept: "*/*" },
  });
  assert.equal(wildcard.headers.get("content-type"), "application/json; charset=utf-8");

  const forcedLd = await fetchWorker(env, "/v1/terms/repeatability?format=jsonld", {
    headers: { accept: "application/json" },
  });
  assert.equal(forcedLd.headers.get("content-type"), "application/ld+json; charset=utf-8");

  const forcedJson = await fetchWorker(env, "/v1/terms/repeatability?format=json", {
    headers: { accept: "application/ld+json" },
  });
  assert.equal(forcedJson.headers.get("content-type"), "application/json; charset=utf-8");
});

test("SITE_ORIGIN overrides the JSON-LD @id origin", async () => {
  const customEnv = { ...env, SITE_ORIGIN: "https://www.oimlsmart.org/" };
  const { body } = await fetchJson(customEnv, "/v1/terms/repeatability", {
    headers: { accept: "application/ld+json" },
  });
  assert.equal(body["@id"], "https://www.oimlsmart.org/v1/terms/repeatability");
});

test("routing errors: 404 unknown route, 405 wrong method with Allow header", async () => {
  const unknown = await fetchJson(env, "/nope");
  assert.equal(unknown.response.status, 404);
  assert.equal(unknown.body.error.code, "not_found");

  const wrongListMethod = await fetchJson(env, "/v1/terms", { method: "POST" });
  assert.equal(wrongListMethod.response.status, 405);
  assert.equal(wrongListMethod.response.headers.get("allow"), "GET");
  assert.equal(wrongListMethod.body.error.code, "method_not_allowed");

  const wrongHealthMethod = await fetchJson(env, "/healthz", { method: "POST" });
  assert.equal(wrongHealthMethod.response.status, 405);

  const getMcp = await fetchJson(env, "/mcp");
  assert.equal(getMcp.response.status, 405);
  assert.equal(getMcp.response.headers.get("allow"), "POST");
});

test("front-door /concepts-management prefix is stripped for all routes", async () => {
  const detail = await fetchJson(env, "/concepts-management/v1/terms/repeatability");
  assert.equal(detail.response.status, 200);
  assert.equal(detail.body.term.slug, "repeatability");

  const list = await fetchJson(env, "/concepts-management/v1/terms?limit=1");
  assert.equal(list.response.status, 200);
  assert.equal(list.body.terms.length, 1);
});

test("GET /v1/editorial/review lists prioritized actions and consistency counts", async () => {
  const all = await fetchJson(env, "/v1/editorial/review?limit=200");
  assert.equal(all.response.status, 200);
  assert.equal(all.body.schema, "oiml-g18-editorial-api/1");
  assert.ok(all.body.total > 0);
  assert.ok(all.body.actions.length > 0);
  assert.ok("consistency" in all.body);

  const high = await fetchJson(env, "/v1/editorial/review?priority=high");
  assert.equal(high.response.status, 200);
  assert.ok(high.body.actions.every((a) => a.priority === "high"));

  const bad = await fetchJson(env, "/v1/editorial/review?priority=urgent");
  assert.equal(bad.response.status, 400);
});

test("custom domain root falls back to the static site while API routes stay JSON", async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => { calls.push(String(url)); return new Response("<html>G18</html>", { status: 200, headers: { "content-type": "text/html" } }); };
  try {
    const env2 = { ...env, PAGES_ORIGIN: "https://concepts-management.pages.dev" };
    const res = await fetchWorker(env2, "/");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/html/);
    assert.equal(calls[0], "https://concepts-management.pages.dev/");
    const sub = await fetchWorker(env2, "/g18/current/");
    assert.equal(sub.status, 200);
    assert.equal(calls[1], "https://concepts-management.pages.dev/g18/current/");
    const missing = await fetchJson(env2, "/v1/nope");
    assert.equal(missing.response.status, 404);
  } finally { globalThis.fetch = original; }
});
