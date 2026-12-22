/**
 * Shared types for the G 18 term-usage registry Worker.
 *
 * The Worker talks to Cloudflare D1, but everything is typed against a
 * minimal `SqlDatabase` surface (prepare/bind/all/first) so the same code
 * runs against D1 in production and against `node:sqlite` in the tests
 * (see worker/test/helpers.mjs). No `@cloudflare/workers-types`
 * dependency is needed.
 */

export type SqlValue = string | number | null;

/** Minimal prepared-statement surface shared by D1 and the sqlite test shim. */
export interface SqlStatement {
  bind(...values: SqlValue[]): SqlStatement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
}

export interface SqlDatabase {
  prepare(sql: string): SqlStatement;
}

export interface Env {
  /** D1 binding (wrangler.toml: [[d1_databases]] binding = "DB"). */
  DB: SqlDatabase;
  /**
   * Origin used to build dereferenceable JSON-LD @id values.
   * Defaults to the request origin when unset.
   */
  SITE_ORIGIN?: string;
  PAGES_ORIGIN?: string;
}

export interface Designation {
  type: string;
  status?: string | null;
  text: string;
  usage_info?: string | null;
  field?: string | null;
  international?: boolean;
  [key: string]: unknown;
}

/** One G 18 usage instance: a term as used in one OIML publication. */
export interface UsageInstance {
  id: string;
  edition?: string | null;
  publication?: string | null;
  publication_id?: string | null;
  tc_sc?: string | null;
  year?: number | null;
  clause?: string | null;
  link?: string | null;
  g18_entry?: string | null;
  definition?: string | null;
  consistency?: string;
  consistency_reason?: string;
  lifecycle?: string | null;
  defined?: boolean;
  withdrawn?: boolean;
  [key: string]: unknown;
}

/** Full term record as served by GET /v1/terms/:slug. */
export interface TermRecord {
  slug: string;
  identifier: string;
  name: string;
  designations: Designation[];
  kind: string;
  official_concept: Record<string, unknown> | null;
  editions_present: string[];
  primary_edition: string | null;
  latest_check: Record<string, unknown> | null;
  suggested_actions: unknown[];
  related: unknown[];
  /** ISO 639-3 codes for the languages content is available in. */
  languages: string[];
  usage_instances?: UsageInstance[];
  [key: string]: unknown;
}

/** Compact term record as served by GET /v1/terms. */
export interface TermSummary {
  slug: string;
  identifier: string;
  name: string;
  kind: string;
  editions_present: string[];
  primary_edition: string | null;
  pub_count: number;
  distinct_def_count: number;
  pub_ids: string[];
  tc_scs: string[];
  languages: string[];
  has_withdrawn: boolean;
  alignment_case: number | null;
  alignment_status: string | null;
  designations: Designation[];
}

export type FacetMap = Record<string, number>;

export interface Facets {
  edition: FacetMap;
  tc: FacetMap;
  sc: FacetMap;
  consistency: FacetMap;
  status: FacetMap;
  language: FacetMap;
  kind: FacetMap;
}

export interface SearchResult {
  total: number;
  limit: number;
  offset: number;
  terms: TermSummary[];
  facets: Facets;
}

export interface TermQuery {
  q?: string;
  edition?: string;
  tc?: string;
  sc?: string;
  language?: string;
  consistency?: string;
  status?: string;
  kind?: string;
  limit: number;
  offset: number;
}

export interface HealthStatus {
  ok: boolean;
}

export interface EditorialReviewQuery {
  priority?: string;
  type?: string;
  limit: number;
  offset: number;
}

export interface EditorialReviewResult {
  total: number;
  limit: number;
  offset: number;
  items: Array<Record<string, unknown>>;
  consistency: Record<string, number>;
}

/** Storage abstraction: D1 in production, node:sqlite in the tests. */
export interface TermRepository {
  search(query: TermQuery): Promise<SearchResult>;
  getTerm(slug: string): Promise<TermRecord | null>;
  editorialReview(query: EditorialReviewQuery): Promise<EditorialReviewResult>;
  health(): Promise<HealthStatus>;
}
