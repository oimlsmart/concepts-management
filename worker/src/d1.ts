/**
 * D1-backed TermRepository.
 *
 * SQL is plain SQLite (D1 is SQLite). The only extensions used are
 * standard SQLite JSON1 functions (`json_each`) for the `languages`
 * JSON array column.
 *
 * Filter semantics (documented in worker/README.md):
 *  - `q` tokens are AND-ed substrings of `terms.search_text`
 *    (diacritic-folded, lower-cased, LIKE-escaped).
 *  - `kind` and `language` are term-level facets.
 *  - `edition`, `tc`, `sc`, `consistency` and `status` must all be
 *    satisfied by the SAME usage instance of a term (one EXISTS subquery).
 *  - `tc` accepts either a TC ("TC5"), which matches any SC under it, or a
 *    full TC/SC value ("TC5/SC1"), which matches the combined attribution.
 *  - Facets are corpus-wide counts of terms (not affected by filters).
 */

import {
  escapeLike,
  isCombinedTcValue,
  tokenizeQuery,
} from "./query.ts";
import type {
  Facets,
  HealthStatus,
  SearchResult,
  SqlDatabase,
  SqlValue,
  TermQuery,
  TermRecord,
  TermRepository,
  TermSummary,
  UsageInstance,
  EditorialReviewQuery,
  EditorialReviewResult,
} from "./types.ts";
import type { Designation } from "./types.ts";

interface TermRow {
  slug: string;
  identifier: string;
  name: string;
  kind: string;
  primary_edition: string | null;
  editions_present: string;
  pub_count: number;
  distinct_def_count: number;
  pub_ids: string;
  tc_scs: string;
  languages: string;
  has_withdrawn: number;
  alignment_case: number | null;
  alignment_status: string | null;
  payload: string;
}

interface FacetRow {
  value: string | number | null;
  count: number;
}

const TERM_SELECT = `SELECT t.slug, t.identifier, t.name, t.kind, t.primary_edition,
       t.editions_present, t.pub_count, t.distinct_def_count, t.pub_ids,
       t.tc_scs, t.languages, t.has_withdrawn, t.alignment_case,
       t.alignment_status, t.payload
FROM terms t`;

const FACET_SQL = {
  edition:
    `SELECT u.edition AS value, COUNT(DISTINCT u.term_slug) AS count
     FROM usage_instances u
     WHERE u.edition IS NOT NULL AND u.edition <> ''
     GROUP BY u.edition ORDER BY u.edition ASC`,
  tc:
    `SELECT u.tc AS value, COUNT(DISTINCT u.term_slug) AS count
     FROM usage_instances u
     WHERE u.tc IS NOT NULL AND u.tc <> ''
     GROUP BY u.tc ORDER BY u.tc ASC`,
  sc:
    `SELECT u.sc AS value, COUNT(DISTINCT u.term_slug) AS count
     FROM usage_instances u
     WHERE u.sc IS NOT NULL AND u.sc <> ''
     GROUP BY u.sc ORDER BY u.sc ASC`,
  consistency:
    `SELECT u.consistency AS value, COUNT(DISTINCT u.term_slug) AS count
     FROM usage_instances u
     GROUP BY u.consistency ORDER BY u.consistency ASC`,
  status:
    `SELECT COALESCE(u.lifecycle, 'unknown') AS value, COUNT(DISTINCT u.term_slug) AS count
     FROM usage_instances u
     GROUP BY COALESCE(u.lifecycle, 'unknown') ORDER BY value ASC`,
  language:
    `SELECT j.value AS value, COUNT(DISTINCT t.slug) AS count
     FROM terms t, json_each(t.languages) AS j
     GROUP BY j.value ORDER BY value ASC`,
  kind:
    `SELECT t.kind AS value, COUNT(*) AS count
     FROM terms t
     GROUP BY t.kind ORDER BY value ASC`,
};

export function buildWhere(query: TermQuery): { where: string; params: SqlValue[] } {
  const conditions: string[] = [];
  const params: SqlValue[] = [];

  if (query.q) {
    for (const token of tokenizeQuery(query.q)) {
      conditions.push("t.search_text LIKE ? ESCAPE '\\'");
      params.push(`%${escapeLike(token)}%`);
    }
  }

  if (query.kind) {
    conditions.push("t.kind = ?");
    params.push(query.kind);
  }

  if (query.language) {
    conditions.push("EXISTS (SELECT 1 FROM json_each(t.languages) AS jl WHERE jl.value = ?)");
    params.push(query.language);
  }

  const instanceConditions: string[] = [];
  const instanceParams: SqlValue[] = [];

  if (query.edition) {
    instanceConditions.push("u.edition = ?");
    instanceParams.push(query.edition);
  }

  if (query.tc) {
    if (isCombinedTcValue(query.tc)) {
      instanceConditions.push("u.tc_sc = ?");
      instanceParams.push(query.tc);
    } else {
      instanceConditions.push("u.tc = ?");
      instanceParams.push(query.tc);
    }
  }

  if (query.sc) {
    instanceConditions.push("u.sc = ?");
    instanceParams.push(query.sc);
  }

  if (query.consistency) {
    instanceConditions.push("u.consistency = ?");
    instanceParams.push(query.consistency);
  }

  if (query.status) {
    instanceConditions.push("COALESCE(u.lifecycle, 'unknown') = ?");
    instanceParams.push(query.status);
  }

  if (instanceConditions.length > 0) {
    conditions.push(
      `EXISTS (SELECT 1 FROM usage_instances u WHERE u.term_slug = t.slug AND ${instanceConditions.join(" AND ")})`,
    );
    params.push(...instanceParams);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  return { where, params };
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function buildSummary(row: TermRow): TermSummary {
  const payload = parseJson<Record<string, unknown>>(row.payload, {});
  const designations = Array.isArray(payload.designations)
    ? (payload.designations as Designation[])
    : [];
  return {
    slug: row.slug,
    identifier: row.identifier,
    name: row.name,
    kind: row.kind,
    editions_present: parseJson<string[]>(row.editions_present, []),
    primary_edition: row.primary_edition,
    pub_count: Number(row.pub_count),
    distinct_def_count: Number(row.distinct_def_count),
    pub_ids: parseJson<string[]>(row.pub_ids, []),
    tc_scs: parseJson<string[]>(row.tc_scs, []),
    languages: parseJson<string[]>(row.languages, []),
    has_withdrawn: Boolean(row.has_withdrawn),
    alignment_case: row.alignment_case === null ? null : Number(row.alignment_case),
    alignment_status: row.alignment_status,
    designations,
  };
}

async function facetQuery(db: SqlDatabase, sql: string): Promise<Record<string, number>> {
  const result = await db.prepare(sql).all<FacetRow>();
  const facet: Record<string, number> = {};
  for (const row of result.results) {
    if (row.value === null || row.value === undefined) continue;
    const key = String(row.value);
    if (key === "") continue;
    facet[key] = Number(row.count);
  }
  return facet;
}

async function loadFacets(db: SqlDatabase): Promise<Facets> {
  const [edition, tc, sc, consistency, status, language, kind] = await Promise.all([
    facetQuery(db, FACET_SQL.edition),
    facetQuery(db, FACET_SQL.tc),
    facetQuery(db, FACET_SQL.sc),
    facetQuery(db, FACET_SQL.consistency),
    facetQuery(db, FACET_SQL.status),
    facetQuery(db, FACET_SQL.language),
    facetQuery(db, FACET_SQL.kind),
  ]);
  return { edition, tc, sc, consistency, status, language, kind };
}

export function createD1Repository(db: SqlDatabase): TermRepository {
  return {
    async search(query: TermQuery): Promise<SearchResult> {
      const { where, params } = buildWhere(query);

      const totalRow = await db
        .prepare(`SELECT COUNT(*) AS total FROM terms t ${where}`)
        .bind(...params)
        .first<{ total: number }>();
      const total = Number(totalRow?.total ?? 0);

      const rows = await db
        .prepare(
          `${TERM_SELECT} ${where} ORDER BY t.name_normalized ASC, t.slug ASC LIMIT ? OFFSET ?`,
        )
        .bind(...params, query.limit, query.offset)
        .all<TermRow>();

      const facets = await loadFacets(db);

      return {
        total,
        limit: query.limit,
        offset: query.offset,
        terms: rows.results.map(buildSummary),
        facets,
      };
    },

    async getTerm(slug: string): Promise<TermRecord | null> {
      const row = await db
        .prepare("SELECT payload FROM terms WHERE slug = ?")
        .bind(slug)
        .first<{ payload: string }>();
      if (!row) return null;

      const term = parseJson<TermRecord | null>(row.payload, null);
      if (!term) return null;

      const instances = await db
        .prepare(
          "SELECT id, payload FROM usage_instances WHERE term_slug = ? ORDER BY position ASC, id ASC",
        )
        .bind(slug)
        .all<{ id: string; payload: string }>();

      term.usage_instances = instances.results.map((instance) => ({
        id: instance.id,
        ...parseJson<Record<string, unknown>>(instance.payload, {}),
      })) as UsageInstance[];

      return term;
    },

    async editorialReview(query: EditorialReviewQuery): Promise<EditorialReviewResult> {
      const conditions: string[] = [];
      const params: SqlValue[] = [];
      if (query.priority) {
        conditions.push("json_extract(ae.value, '$.priority') = ?");
        params.push(query.priority);
      }
      if (query.type) {
        conditions.push("json_extract(ae.value, '$.type') = ?");
        params.push(query.type);
      }
      const where = conditions.length ? `AND ${conditions.join(" AND ")}` : "";
      const from = `FROM terms t, json_each(t.payload, '$.suggested_actions') ae WHERE 1=1 ${where}`;
      const totalRow = await db
        .prepare(`SELECT COUNT(*) AS total ${from}`)
        .bind(...params)
        .first<{ total: number }>();
      const rows = await db
        .prepare(
          `SELECT t.slug, t.name, t.identifier, t.primary_edition, ae.value AS action_json
           ${from}
           ORDER BY CASE json_extract(ae.value, '$.priority')
                      WHEN 'high' THEN 0 WHEN 'medium' THEN 1
                      WHEN 'low' THEN 2 ELSE 3 END,
                    t.name_normalized ASC, t.slug ASC, ae.key ASC
           LIMIT ? OFFSET ?`,
        )
        .bind(...params, query.limit, query.offset)
        .all<{ slug: string; name: string; identifier: string; primary_edition: string | null; action_json: string }>();
      const items = rows.results.map((row) => {
        const action = parseJson<Record<string, unknown>>(row.action_json, {}) ?? {};
        return {
          slug: row.slug,
          name: row.name,
          identifier: row.identifier,
          primary_edition: row.primary_edition,
          type: action.type ?? null,
          priority: action.priority ?? null,
          description: action.description ?? null,
          publication_ids: action.publication_ids ?? [],
          vocab_ref: action.vocab_ref ?? null,
        };
      });
      const consistency = await facetQuery(db, FACET_SQL.consistency);
      return { total: Number(totalRow?.total ?? 0), limit: query.limit, offset: query.offset, items, consistency };
    },

    async health(): Promise<HealthStatus> {
      try {
        await db.prepare("SELECT 1 AS ok").first();
        return { ok: true };
      } catch {
        return { ok: false };
      }
    },
  };
}
