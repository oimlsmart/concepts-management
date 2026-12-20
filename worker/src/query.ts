/**
 * Pure query helpers for the G 18 term-usage registry Worker.
 *
 * Framework-free and side-effect free: unit-tested under plain
 * `node --test` (Node strips the TypeScript types) and shared by the
 * HTTP handler, the D1 repository, the MCP tool layer and the ingest
 * script.
 */

import type { TermQuery } from "./types.ts";

export class RequestValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RequestValidationError";
  }
}

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

export const CONSISTENCY_VALUES: readonly string[] = ["ok", "partial", "ko", "pending"];
export const STATUS_VALUES: readonly string[] = ["current", "retired", "withdrawn", "unknown"];

const LANGUAGE_ALIASES: Record<string, string> = {
  en: "eng",
  eng: "eng",
  fr: "fra",
  fra: "fra",
};

/**
 * Fold text for substring search: NFKD, strip combining marks, lowercase,
 * collapse whitespace. "Système" -> "systeme".
 */
export function normalizeText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Split a free-text query into normalized, de-duplicated search tokens. */
export function tokenizeQuery(q: string): string[] {
  const normalized = normalizeText(q);
  if (normalized === "") return [];
  const seen = new Set<string>();
  for (const token of normalized.split(" ")) {
    if (token !== "") seen.add(token);
  }
  return [...seen];
}

/** Escape a literal token for use with SQL `LIKE ... ESCAPE '\'`. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Canonical ISO 639-3 language code. Accepts ISO 639-1 ("en", "fr"),
 * ISO 639-3 ("eng", "fra") and BCP 47 tags ("fr-CA", "en_US").
 * Unknown languages are lowercased and passed through (the query then
 * simply matches nothing).
 */
export function canonicalLanguage(value: string): string {
  const raw = value.trim().toLowerCase();
  if (raw === "") return "";
  const primary = raw.split(/[-_]/)[0];
  if (primary === "") return "";
  return LANGUAGE_ALIASES[primary] ?? primary;
}

/**
 * Edition identifiers appear as "2010", "202X" (upper case) and
 * "vim-2013"/"viml-2022" (lower case). Normalize both spellings.
 */
export function normalizeEdition(value: string): string {
  const raw = value.trim();
  if (raw === "") return "";
  if (/^202x$/i.test(raw)) return "202X";
  return raw.toLowerCase();
}

/** TC/SC values are upper-case ("TC5", "SC1", "BIML", "TC5/SC1"). */
export function normalizeTcValue(value: string): string {
  return value.trim().toUpperCase();
}

export function isCombinedTcValue(value: string): boolean {
  return value.includes("/");
}

/**
 * Split a `tc_sc` value ("TC5/SC1", "TC8", "BIML", "OIML-CS/SC7") into its
 * TC and SC parts. Both parts are upper-case; missing parts are null.
 */
export function tcScParts(tcSc: unknown): { tc: string | null; sc: string | null } {
  const value = typeof tcSc === "string" ? tcSc.trim() : "";
  if (value === "") return { tc: null, sc: null };
  const slash = value.indexOf("/");
  if (slash === -1) return { tc: value.toUpperCase(), sc: null };
  const tc = value.slice(0, slash).trim();
  const sc = value.slice(slash + 1).trim();
  return {
    tc: tc === "" ? null : tc.toUpperCase(),
    sc: sc === "" ? null : sc.toUpperCase(),
  };
}

/** Minimal parameter source: URLSearchParams and the MCP argument adapter both fit. */
export interface ParamSource {
  get(name: string): string | null;
}

/**
 * Parse and validate the search query parameters shared by
 * `GET /v1/terms` and the `search_g18_terms` MCP tool.
 *
 * - `limit` defaults to 50 and is clamped to 200; non-integers or < 1 are
 *   rejected with RequestValidationError.
 * - `offset` defaults to 0; negative or non-integer values are rejected.
 * - `consistency` and `status` are validated against their enums.
 * - Unknown filter values for `edition`, `tc`, `sc`, `language` and `kind`
 *   are allowed and simply match nothing.
 */
export function parseSearchParams(params: ParamSource): TermQuery {
  const query: TermQuery = { limit: DEFAULT_LIMIT, offset: 0 };

  const q = params.get("q");
  if (q !== null && q.trim() !== "") query.q = q.trim();

  const edition = params.get("edition");
  if (edition !== null && edition.trim() !== "") query.edition = normalizeEdition(edition);

  const tc = params.get("tc");
  if (tc !== null && tc.trim() !== "") query.tc = normalizeTcValue(tc);

  const sc = params.get("sc");
  if (sc !== null && sc.trim() !== "") query.sc = normalizeTcValue(sc);

  const language = params.get("language");
  if (language !== null && language.trim() !== "") {
    const canonical = canonicalLanguage(language);
    if (canonical !== "") query.language = canonical;
  }

  const consistency = params.get("consistency");
  if (consistency !== null && consistency.trim() !== "") {
    const value = consistency.trim().toLowerCase();
    if (!CONSISTENCY_VALUES.includes(value)) {
      throw new RequestValidationError(
        `Invalid "consistency" value "${consistency}" (expected one of: ${CONSISTENCY_VALUES.join(", ")})`,
      );
    }
    query.consistency = value;
  }

  const status = params.get("status");
  if (status !== null && status.trim() !== "") {
    const value = status.trim().toLowerCase();
    if (!STATUS_VALUES.includes(value)) {
      throw new RequestValidationError(
        `Invalid "status" value "${status}" (expected one of: ${STATUS_VALUES.join(", ")})`,
      );
    }
    query.status = value;
  }

  const kind = params.get("kind");
  if (kind !== null && kind.trim() !== "") query.kind = kind.trim().toLowerCase();

  const limitRaw = params.get("limit");
  if (limitRaw !== null && limitRaw.trim() !== "") {
    const limit = Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RequestValidationError(`Invalid "limit": expected a positive integer`);
    }
    query.limit = Math.min(limit, MAX_LIMIT);
  }

  const offsetRaw = params.get("offset");
  if (offsetRaw !== null && offsetRaw.trim() !== "") {
    const offset = Number(offsetRaw);
    if (!Number.isInteger(offset) || offset < 0) {
      throw new RequestValidationError(`Invalid "offset": expected a non-negative integer`);
    }
    query.offset = offset;
  }

  return query;
}
