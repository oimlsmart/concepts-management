#!/usr/bin/env node
/**
 * Build the D1 ingest artifacts for the G 18 term-usage registry Worker.
 *
 * Input:  web/src/data/terms.json (the concepts-management export;
 *         override with G18_TERMS_JSON).
 * Output: <output-dir>/g18-terms.json  — normalized rows as JSON
 *         <output-dir>/g18-terms.sql   — D1/SQLite statements (schema.sql
 *                                        must be applied first)
 *         Output dir defaults to worker/dist; override with G18_OUTPUT_DIR.
 *
 * No credentials, no network: a pure file transform. Output is
 * deterministic (no timestamps, terms sorted by slug) so re-runs diff
 * cleanly. `wrangler d1 execute DB --file dist/g18-terms.sql` loads the
 * snapshot; the SQL starts with DELETE statements so it refreshes the
 * two tables to exactly this snapshot.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { normalizeText, tcScParts } from "../src/query.ts";

export const INGEST_SCHEMA = "oiml-g18-ingest/1";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const WORKER_ROOT = resolve(SCRIPT_DIR, "..");
const REPO_ROOT = resolve(WORKER_ROOT, "..");

export const DEFAULT_INPUT_PATH = resolve(REPO_ROOT, "web", "src", "data", "terms.json");
export const DEFAULT_OUTPUT_DIR = resolve(WORKER_ROOT, "dist");

export const TERM_COLUMNS = [
  "slug",
  "identifier",
  "name",
  "name_normalized",
  "kind",
  "primary_edition",
  "editions_present",
  "pub_count",
  "distinct_def_count",
  "pub_ids",
  "tc_scs",
  "has_withdrawn",
  "alignment_case",
  "alignment_status",
  "languages",
  "search_text",
  "payload",
];

export const USAGE_INSTANCE_COLUMNS = [
  "id",
  "term_slug",
  "position",
  "edition",
  "publication_id",
  "publication",
  "tc_sc",
  "tc",
  "sc",
  "year",
  "clause",
  "link",
  "g18_entry",
  "definition",
  "lifecycle",
  "consistency",
  "consistency_reason",
  "defined",
  "withdrawn",
  "payload",
];

/** Resolve input/output paths from the environment (G18_TERMS_JSON / G18_OUTPUT_DIR). */
export function resolvePaths(env = process.env) {
  const inputPath = env.G18_TERMS_JSON ? resolve(env.G18_TERMS_JSON) : DEFAULT_INPUT_PATH;
  const outputDir = env.G18_OUTPUT_DIR ? resolve(env.G18_OUTPUT_DIR) : DEFAULT_OUTPUT_DIR;
  return { inputPath, outputDir };
}

/**
 * Languages for which the term has content: "eng" always (G 18 terms and
 * usage instances are English), plus "fra" when the linked VIM/VIML
 * official concept carries French content. Never inferred from the prose.
 */
export function termLanguages(term) {
  const languages = new Set(["eng"]);
  const official = term.official_concept;
  if (official && typeof official === "object") {
    for (const key of ["full_concept", "cited_concept", "latest_concept"]) {
      const localized = official[key];
      if (localized && typeof localized === "object" && localized.fra) languages.add("fra");
    }
  }
  return [...languages].sort();
}

/** Normalized searchable text: name, slug, identifier, designations, instance definitions. */
export function buildSearchText(term) {
  const parts = [term.name, term.slug, term.identifier];
  for (const designation of term.designations ?? []) parts.push(designation?.text);
  for (const publication of term.publications ?? []) parts.push(publication?.definition);
  const seen = new Set();
  const out = [];
  for (const part of parts) {
    const normalized = normalizeText(part);
    if (normalized !== "" && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out.join(" ");
}

function distinctDefinitionCount(publications) {
  const seen = new Set();
  for (const publication of publications) {
    const definition = typeof publication?.definition === "string" ? publication.definition.trim() : "";
    if (definition !== "") seen.add(definition);
  }
  return seen.size;
}

function nonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Normalize one terms.json record into one `terms` row and its
 * `usage_instances` rows.
 */
export function normalizeTerm(term) {
  if (!term || typeof term !== "object" || typeof term.slug !== "string" || term.slug.trim() === "") {
    throw new Error("Each term must be an object with a non-empty string slug");
  }
  const slug = term.slug;
  const publications = Array.isArray(term.publications) ? term.publications : [];
  const languages = termLanguages(term);

  const pubIds = [];
  const tcScs = [];
  for (const publication of publications) {
    const publicationId = nonEmptyString(publication?.publication_id);
    if (publicationId && !pubIds.includes(publicationId)) pubIds.push(publicationId);
    const tcSc = nonEmptyString(publication?.tc_sc);
    if (tcSc && !tcScs.includes(tcSc)) tcScs.push(tcSc);
  }
  pubIds.sort();
  tcScs.sort();

  const { publications: _omitted, ...payloadBase } = term;
  const payload = { ...payloadBase, languages };

  const termRow = {
    slug,
    identifier: typeof term.identifier === "string" ? term.identifier : "",
    name: typeof term.name === "string" ? term.name : "",
    name_normalized: normalizeText(term.name),
    kind: typeof term.kind === "string" ? term.kind : "",
    primary_edition: nonEmptyString(term.primary_edition),
    editions_present: JSON.stringify(Array.isArray(term.editions_present) ? term.editions_present : []),
    pub_count: publications.length,
    distinct_def_count: distinctDefinitionCount(publications),
    pub_ids: JSON.stringify(pubIds),
    tc_scs: JSON.stringify(tcScs),
    has_withdrawn: publications.some((publication) => publication?.withdrawn === true) ? 1 : 0,
    alignment_case:
      term.alignment && typeof term.alignment === "object" && typeof term.alignment.case === "number"
        ? term.alignment.case
        : null,
    alignment_status:
      term.alignment && typeof term.alignment === "object" && typeof term.alignment.alignment === "string"
        ? term.alignment.alignment
        : null,
    languages: JSON.stringify(languages),
    search_text: buildSearchText(term),
    payload: JSON.stringify(payload),
  };

  const usageInstances = publications.map((publication, position) => {
    const tcSc = nonEmptyString(publication?.tc_sc);
    const { tc, sc } = tcScParts(tcSc);
    return {
      id: `${slug}#${position}`,
      term_slug: slug,
      position,
      edition: nonEmptyString(publication?.edition),
      publication_id: nonEmptyString(publication?.publication_id),
      publication: nonEmptyString(publication?.publication),
      tc_sc: tcSc,
      tc,
      sc,
      year: typeof publication?.year === "number" && Number.isFinite(publication.year) ? publication.year : null,
      clause: nonEmptyString(publication?.clause),
      link: nonEmptyString(publication?.link),
      g18_entry: nonEmptyString(publication?.g18_entry),
      definition: typeof publication?.definition === "string" ? publication.definition : null,
      lifecycle: nonEmptyString(publication?.lifecycle),
      consistency: nonEmptyString(publication?.consistency) ?? "pending",
      consistency_reason: typeof publication?.consistency_reason === "string" ? publication.consistency_reason : "",
      defined: publication?.defined === true ? 1 : 0,
      withdrawn: publication?.withdrawn === true ? 1 : 0,
      payload: JSON.stringify(publication ?? {}),
    };
  });

  return { termRow, usageInstances };
}

/** Normalize the whole terms array into deterministic rows + meta. */
export function normalizeDataset(terms) {
  if (!Array.isArray(terms)) {
    throw new Error("Expected the terms export to be a JSON array");
  }
  const sorted = [...terms].sort((a, b) => {
    const left = String(a?.slug ?? "");
    const right = String(b?.slug ?? "");
    return left < right ? -1 : left > right ? 1 : 0;
  });

  const termRows = [];
  const usageInstanceRows = [];
  const seenSlugs = new Set();
  const languageCounts = {};

  for (const term of sorted) {
    const { termRow, usageInstances } = normalizeTerm(term);
    if (seenSlugs.has(termRow.slug)) {
      throw new Error(`Duplicate term slug "${termRow.slug}" in input`);
    }
    seenSlugs.add(termRow.slug);
    termRows.push(termRow);
    for (const instance of usageInstances) usageInstanceRows.push(instance);
    for (const language of JSON.parse(termRow.languages)) {
      languageCounts[language] = (languageCounts[language] ?? 0) + 1;
    }
  }

  const orderedLanguageCounts = {};
  for (const key of Object.keys(languageCounts).sort()) orderedLanguageCounts[key] = languageCounts[key];

  return {
    schema: INGEST_SCHEMA,
    meta: {
      term_count: termRows.length,
      usage_instance_count: usageInstanceRows.length,
      language_counts: orderedLanguageCounts,
    },
    terms: termRows,
    usage_instances: usageInstanceRows,
  };
}

/** Quote a JS value as an SQLite literal (single quotes doubled). */
export function sqlLiteral(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Cannot encode non-finite number as SQL literal: ${value}`);
    return String(value);
  }
  let text = String(value);
  if (text.includes("\u0000")) throw new Error("Cannot encode a NUL byte in an SQL string literal");
  text = text.replace(/'/g, "''");
  return `'${text}'`;
}

function insertStatement(table, columns, row) {
  const values = columns.map((column) => sqlLiteral(row[column])).join(", ");
  return `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${values});`;
}

/** Build the full refresh script (DELETE + INSERT) for a normalized dataset. */
export function buildSql(dataset) {
  const lines = [];
  lines.push("-- Generated by worker/scripts/ingest.mjs — do not edit by hand.");
  lines.push("-- Apply worker/schema.sql first; this script refreshes the snapshot.");
  lines.push("DELETE FROM usage_instances;");
  lines.push("DELETE FROM terms;");
  for (const row of dataset.terms) {
    lines.push(insertStatement("terms", TERM_COLUMNS, row));
  }
  for (const row of dataset.usage_instances) {
    lines.push(insertStatement("usage_instances", USAGE_INSTANCE_COLUMNS, row));
  }
  return `${lines.join("\n")}\n`;
}

/** Run the ingest: read input JSON, write g18-terms.json and g18-terms.sql. */
export function main(env = process.env) {
  const { inputPath, outputDir } = resolvePaths(env);
  const raw = JSON.parse(readFileSync(inputPath, "utf8"));
  if (!Array.isArray(raw)) {
    throw new Error(`Expected a JSON array of terms in ${inputPath}`);
  }
  const dataset = normalizeDataset(raw);
  const sql = buildSql(dataset);

  mkdirSync(outputDir, { recursive: true });
  const jsonPath = join(outputDir, "g18-terms.json");
  const sqlPath = join(outputDir, "g18-terms.sql");
  writeFileSync(jsonPath, JSON.stringify(dataset));
  writeFileSync(sqlPath, sql);

  const languages = Object.entries(dataset.meta.language_counts)
    .map(([language, count]) => `${language}=${count}`)
    .join(", ");
  console.log(
    `ingest: ${dataset.meta.term_count} terms, ${dataset.meta.usage_instance_count} usage instances (${languages})`,
  );
  console.log(`ingest: read ${inputPath}`);
  console.log(`ingest: wrote ${jsonPath}`);
  console.log(`ingest: wrote ${sqlPath} (apply worker/schema.sql first)`);

  return { dataset, sql, jsonPath, sqlPath };
}

const invokedDirectly =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main();
}
