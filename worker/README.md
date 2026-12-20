# G 18 term-usage registry — Worker slice

The self-contained Cloudflare Worker app for the OIML G 18 term-usage
registry (TODO.sota-2027 D2.1, "G18 app: Worker app (D1)"). It serves the
G 18 terms and their usage instances (how each term is used in an OIML
Recommendation/Document, with clause link, TC/SC attribution and LLM
consistency verdict) from D1 with a JSON API, JSON-LD content negotiation
and a minimal MCP endpoint.

**Status:** non-deployment slice. Nothing here is wired into CI, no D1
database has been created, and no Worker has been deployed. All
deployment / owner-gated steps are listed at the bottom.

## Layout

```
worker/
  src/
    index.ts     Cloudflare Worker entry (default export { fetch })
    handler.ts   HTTP routing, content negotiation, error envelopes
    d1.ts        D1-backed repository (SQL queries, facets)
    query.ts     pure query helpers (normalization, parameter parsing)
    jsonld.ts    JSON-LD builders for terms and term lists
    mcp.ts       POST /mcp JSON-RPC handler (search_g18_terms, get_g18_term)
    types.ts     shared TypeScript types (no Cloudflare type dependency)
  scripts/
    ingest.mjs   terms.json -> normalized rows -> D1 SQL + JSON
  schema.sql     D1 (SQLite) schema: terms + usage_instances
  test/          node:test suites (node:sqlite-backed D1 shim)
  wrangler.toml  deployment placeholders (database_id is a placeholder)
  tsconfig.json  typecheck config (uses the web workspace's TypeScript)
```

## Quick start (no credentials needed)

Requires Node 24 (or Node ≥ 22.18 for native TypeScript type stripping
and the built-in `node:sqlite`).

```bash
cd worker

# Run the test suite (uses in-memory node:sqlite, no D1, no network)
npm test

# Build the D1 ingest snapshot from ../web/src/data/terms.json
#   -> dist/g18-terms.json  (normalized rows)
#   -> dist/g18-terms.sql   (DELETE + INSERT snapshot; gitignored)
npm run ingest

# Optional typecheck using the existing web workspace compiler
../web/node_modules/.bin/tsc -p tsconfig.json
```

`ingest.mjs` path configuration (environment variables):

| Variable          | Default                        | Meaning                    |
|-------------------|--------------------------------|----------------------------|
| `G18_TERMS_JSON`  | `web/src/data/terms.json`      | concepts-management export |
| `G18_OUTPUT_DIR`  | `worker/dist`                  | where SQL/JSON are written |

The input is the existing concepts-management `terms.json` export (1,817
terms, 5,661 usage instances in the current snapshot; `eng=1817`,
`fra=141`). No network, no credentials, no LLM calls; output is
deterministic (no timestamps, terms sorted by slug).

## Schema (`schema.sql`)

Two tables (plus indexes). JSON columns hold arrays/objects verbatim;
`payload` stores the full JSON record so the API can return complete
fidelity without re-joining every field.

- `terms` — one row per G 18 term: `slug` (PK), `identifier`, `name`,
  `name_normalized` (diacritic-folded), `kind`, `primary_edition`,
  `editions_present` (JSON), `pub_count`, `distinct_def_count`,
  `pub_ids` (JSON), `tc_scs` (JSON), `has_withdrawn`, `alignment_case`,
  `alignment_status`, `languages` (JSON, ISO 639-3), `search_text`
  (normalized name/slug/identifier/designations/definitions),
  `payload` (JSON: the term record without `publications`, plus
  `languages`).
- `usage_instances` — one row per publication usage: `id`
  (`<slug>#<position>`), `term_slug` (FK), `position` (source order),
  `edition`, `publication_id`, `publication`, `tc_sc`, `tc`, `sc`
  (`TC5/SC1` split into `TC5` + `SC1`; NULL when absent), `year`,
  `clause`, `link`, `g18_entry`, `definition`, `lifecycle`
  (`current`/`retired`/`withdrawn`/NULL), `consistency`
  (`ok`/`partial`/`ko`/`pending`), `consistency_reason`, `defined`,
  `withdrawn`, `payload` (JSON: the original publication instance).

Loading the snapshot:

```bash
wrangler d1 execute DB --file schema.sql --local      # or --remote
wrangler d1 execute DB --file dist/g18-terms.sql --local
```

`g18-terms.sql` starts with `DELETE FROM usage_instances; DELETE FROM
terms;` and then inserts the snapshot, so re-applying it refreshes to
exactly the ingested data.

## HTTP API

All JSON responses are UTF-8. Error responses use:

```json
{ "schema": "oiml-g18-error-api/1", "error": { "code": "invalid_request", "message": "..." } }
```

HTTP codes: 400 `invalid_request`, 404 `not_found`, 405
`method_not_allowed` (with an `Allow` header), 500 `internal`, 503 from
`/healthz` when D1 is unreachable.

### `GET /healthz`

`200`:

```json
{ "schema": "oiml-g18-health-api/1", "status": "ok", "db": "ok",
  "service": "g18-registry-worker", "version": "0.1.0" }
```

`503` with `"status": "error", "db": "error"` when the DB check fails.
`Cache-Control: no-store`.

### `GET /v1/terms`

Envelope: `oiml-g18-terms-api/1`

```json
{
  "schema": "oiml-g18-terms-api/1",
  "total": 1817,
  "count": 50,
  "limit": 50,
  "offset": 0,
  "terms": [ /* TermSummary */ ],
  "facets": {
    "edition": { "2010": 1146, "202X": 1438, "vim-2012": 146 },
    "tc": { "TC5": 136, "TC8": 382 },
    "sc": { "SC1": 284, "SC7": 229 },
    "consistency": { "ko": 9, "ok": 29, "partial": 41, "pending": 1807 },
    "status": { "current": 1539, "retired": 767, "unknown": 36, "withdrawn": 89 },
    "language": { "eng": 1817, "fra": 141 },
    "kind": { "defined_in_vim": 249, "defined_in_viml": 149, "oiml_original": 1419 }
  }
}
```

Each `TermSummary` has: `slug`, `identifier`, `name`, `kind`,
`editions_present`, `primary_edition`, `pub_count`, `distinct_def_count`,
`pub_ids`, `tc_scs`, `languages`, `has_withdrawn`, `alignment_case`,
`alignment_status`, `designations`. Default order: normalized `name`
ascending, then `slug`.

Query parameters:

| Param         | Semantics |
|---------------|-----------|
| `q`           | Diacritic-insensitive keyword search over normalized name, slug, identifier, designations and usage definitions. Whitespace-separated tokens are AND-ed; `%`/`_` are literal. |
| `edition`     | Usage instance edition: `2010`, `202X` (case-insensitive), or vocabulary edition slugs such as `vim-2012`, `viml-2022`. |
| `tc`          | Technical committee (`TC5`) or full TC/SC value (`TC5/SC1`). Case-insensitive. |
| `sc`          | Subcommittee (`SC1`). Case-insensitive. |
| `language`    | `en`/`eng` (all terms); `fr`/`fra` (terms whose linked VIM/VIML official concept carries French content). BCP 47 tags accepted (`fr-CA` → `fra`). See "Language semantics" below. |
| `consistency` | `ok`, `partial`, `ko`, `pending` — usage-instance verdict. Validated; other values are 400. |
| `status`      | `current`, `retired`, `withdrawn`, `unknown` — usage-instance lifecycle of the sourcing publication. Validated; other values are 400. |
| `kind`        | `oiml_original`, `defined_in_vim`, `defined_in_viml`. |
| `limit`       | Default 50, positive integer, clamped to 200. Invalid → 400. |
| `offset`      | Default 0, non-negative integer. Invalid → 400. |
| `format`      | `json` (default) or `jsonld`; overrides `Accept`. |
| `edition`/`tc`/`sc`/`language`/`kind` filter values that do not match any record simply return an empty result set. |

Filter semantics:

- **Term-level filters** (`q`, `kind`, `language`) apply to the term row.
- **Instance-level filters** (`edition`, `tc`, `sc`, `consistency`,
  `status`) must all be satisfied by the **same usage instance** of a
  term (one `EXISTS` subquery). `edition=2010&consistency=ok` matches a
  term only if one 2010 instance is OK.
- **Facets are corpus-wide** counts of distinct terms per facet value
  (not affected by the current filters). `tc`/`sc` count the terms that
  have at least one instance with that attribution.

### `GET /v1/terms/:slug`

`:slug` is the term slug (URL-encoded). Envelope: `oiml-g18-term-api/1`

```json
{ "schema": "oiml-g18-term-api/1", "term": { ... } }
```

`term` is the full term record (`slug`, `identifier`, `name`,
`designations`, `kind`, `official_concept`, `editions_present`,
`primary_edition`, `latest_check`, `suggested_actions`, `related`,
`vocab_presence`, `alignment`, `languages`) plus `usage_instances` in
source order. Each usage instance is the original publication instance
(definition, notes/paragraphs, source lineage, `consistency`,
`consistency_reason`, `lifecycle`, `withdrawn`, `clause`, `link`, …)
with an added `id` (`"<slug>#<position>"`). Unknown slug → 404.

### JSON-LD content negotiation

`GET /v1/terms` and `GET /v1/terms/:slug` return JSON-LD when the request
sends `Accept: application/ld+json` (highest q-value wins; ties go to
JSON-LD) or `?format=jsonld`. `?format=json` forces the envelope. All
negotiated responses carry `Vary: Accept`.

- Detail: `skos:Concept` with `@id` =
  `<SITE_ORIGIN or request origin>/v1/terms/<slug>`, `dcterms:identifier`,
  `skos:notation`, preferred designations → `skos:prefLabel`, other
  expressions → `skos:altLabel`, `g18:symbol` / `g18:abbreviation`,
  linked official-concept `definition_text` → `skos:definition` (labelled
  `en`), `g18:officialConcept`, `g18:edition`, `g18:kind`,
  `g18:languages`, `g18:alignmentStatus`, `g18:alignmentCase`, and
  `g18:usageInstance` nodes (`g18:publication`, `g18:publicationId`,
  `g18:edition`, `g18:clause`, `g18:tcSc`, `g18:consistency`,
  `g18:consistencyReason`, `g18:lifecycle`, `g18:definition`,
  `g18:entry`, `g18:withdrawn`, `schema:url`).
- List: `schema:ItemList` with `schema:numberOfItems` and
  `schema:itemListElement` items pointing at each term IRI.

The `g18:` namespace (`https://www.oimlsmart.org/ns/g18#`) is provisional
pending the D2.1 vocabulary-graph alignment.

### MCP (`POST /mcp`)

Stateless JSON-RPC 2.0 over HTTP (no session, no SSE), protocol version
`2025-03-26`. Supported methods: `initialize`, `ping`, `tools/list`,
`tools/call`, and `notifications/*` (e.g. `notifications/initialized` →
`202` with empty body). Unknown method → `-32601`; invalid request →
`-32600`; invalid tool args/name → `-32602`; parse error → HTTP 400 with
`-32700`; tool failure (unknown slug) → result with `isError: true`.

Tools:

- `search_g18_terms` — arguments mirror the `GET /v1/terms` filters
  (`q`, `edition`, `tc`, `sc`, `language`, `consistency`, `status`,
  `kind`, `limit`, `offset`); returns the same terms envelope as text
  JSON in `result.content[0].text`.
- `get_g18_term` — `{ "slug": "<slug>" }`; returns the same term envelope
  as `GET /v1/terms/:slug`.

```json
// request
{ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
  "params": { "name": "get_g18_term", "arguments": { "slug": "repeatability" } } }
// response (excerpt)
{ "jsonrpc": "2.0", "id": 1, "result": {
  "content": [{ "type": "text", "text": "{\"schema\":\"oiml-g18-term-api/1\",\"term\":{...}}" }],
  "isError": false } }
```

## Tests

`npm test` runs `node --test test/*.test.mjs` (63 tests, no external
dependencies). The handler and MCP suites drive the real Worker fetch
handler (`src/index.ts`) against an in-memory `node:sqlite` database
loaded from the committed `schema.sql` and the ingest-generated SQL for
a small hand-built fixture (`test/fixtures.mjs`) wrapped in a minimal
D1-compatible shim (`test/helpers.mjs`).

Suites:

- `test/query.test.mjs` — normalization, diacritic folding, LIKE
  escaping, language/edition/TC-SC parsing, parameter validation.
- `test/ingest.test.mjs` — normalization, determinism, SQL escaping and
  execution, CLI with `G18_TERMS_JSON` / `G18_OUTPUT_DIR`, malformed input.
- `test/jsonld.test.mjs` — SKOS/g18 JSON-LD mapping and ItemList.
- `test/handler.test.mjs` — routing, facets, every filter, same-instance
  semantics, pagination, detail, content negotiation, errors, 405s.
- `test/mcp.test.mjs` — initialize, notifications, tools/list,
  tools/call for both tools, JSON-RPC errors, batches, 202 notifications.

## Language semantics (read before trusting the `language` facet)

The G 18 corpus is English-only: terms and usage definitions are exported
in English, and the source export carries no language field. The worker
therefore does not invent language tags:

- every term has language `eng`;
- a term additionally has `fra` when its linked VIM/VIML official concept
  carries French content (`official_concept.full_concept.fra`,
  `cited_concept.fra` or `latest_concept.fra`), i.e. 141 of 1,817 terms in
  the current snapshot;
- `language=fr` means "has a French official-concept presentation", not
  "has a French G 18 definition".

## Provenance and caveats

- All data comes from the concepts-management `web/src/data/terms.json`
  export (itself derived from the vocab datasets and the committed LLM
  consistency cache). Consistent with existing static site: consistency
  verdicts are LLM classifications and advisory — they are evidence for
  editorial review, not decisions; `consistency_reason` is the evidence.
- `terms.json` is generated and not committed to git; the worker tests
  use `test/fixtures.mjs`, not the generated file.
- IDs: term URLs are slugs (the export's `identifier` is not unique —
  1,764 unique identifiers for 1,817 terms); usage-instance ids are
  `<slug>#<position>`.
- `distinct_def_count` counts distinct trimmed `definition` strings per
  term in this snapshot (a local simplification, not the site's
  deduplicated count).
- `q` searches definitions as well as names/designations/identifiers, so
  common words can match broadly.

## Deployment placeholders and remaining gates

`wrangler.toml` is a placeholder: `database_id` is all zeros, no route
or custom domain is configured, and no GitHub Actions workflow references
this directory.

Owner/deployment gates that remain (deliberately out of this slice):

1. Owner prioritization of the full G 18 Worker/D1 app (TODO.sota-2027
   §7.6) and a decision to move `g18-registry`/`concepts-management`
   redirects.
2. `wrangler d1 create g18-registry` and replacing `database_id`; choosing
   the route/custom domain (e.g. `vocab.oimlsmart.org` sibling) and
   `SITE_ORIGIN`.
3. Creating a deploy workflow/CI job (schema + ingest + `wrangler deploy`,
   Cloudflare credentials as secrets) — none is added here.
4. Editorial review workflow for LLM verdicts and evidence presentation
   (UI) — API/MCP only in this slice.
5. Optional follow-ups: semantic search, citation anchors, redirects,
   and aligning the provisional `g18:` JSON-LD namespace and identifiers
   with the D2.1 vocabulary graph.
