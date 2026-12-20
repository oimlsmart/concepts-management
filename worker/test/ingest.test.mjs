import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  buildSearchText,
  buildSql,
  DEFAULT_INPUT_PATH,
  DEFAULT_OUTPUT_DIR,
  normalizeDataset,
  normalizeTerm,
  resolvePaths,
  sqlLiteral,
  termLanguages,
} from "../scripts/ingest.mjs";
import { FIXTURE_TERMS } from "./fixtures.mjs";

const WORKER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const INGEST_SCRIPT = join(WORKER_ROOT, "scripts", "ingest.mjs");
const SCHEMA_SQL = readFileSync(join(WORKER_ROOT, "schema.sql"), "utf8");

test("normalizeDataset produces the expected row counts and meta", () => {
  const dataset = normalizeDataset(FIXTURE_TERMS);
  assert.equal(dataset.schema, "oiml-g18-ingest/1");
  assert.equal(dataset.meta.term_count, 7);
  assert.equal(dataset.meta.usage_instance_count, 11);
  assert.deepEqual(dataset.meta.language_counts, { eng: 7, fra: 2 });
  assert.equal(dataset.terms.length, 7);
  assert.equal(dataset.usage_instances.length, 11);
  // Deterministic ordering: terms sorted by slug.
  assert.deepEqual(
    dataset.terms.map((row) => row.slug),
    [
      "absolute-error",
      "biml-bureau",
      "external-acceptance",
      "repeatability",
      "systeme-international",
      "type-approval",
      "withdrawn-gauge",
    ],
  );
});

test("normalizeDataset is deterministic", () => {
  const first = normalizeDataset(FIXTURE_TERMS);
  const second = normalizeDataset([...FIXTURE_TERMS].reverse());
  assert.deepEqual(first, second);
  assert.equal(buildSql(first), buildSql(second));
});

test("normalizeTerm derives TC/SC, ids, booleans, languages and payload", () => {
  const repeatability = FIXTURE_TERMS.find((term) => term.slug === "repeatability");
  const { termRow, usageInstances } = normalizeTerm(repeatability);

  assert.equal(termRow.name_normalized, "repeatability");
  assert.equal(termRow.pub_count, 3);
  assert.equal(termRow.distinct_def_count, 3);
  assert.deepEqual(JSON.parse(termRow.pub_ids), ["OIML R 22:1993", "OIML R 76-1:2006", "OIML V 2-200:1993"]);
  assert.deepEqual(JSON.parse(termRow.tc_scs), ["TC5/SC1", "TC8/SC7"]);
  assert.equal(termRow.has_withdrawn, 0);
  assert.equal(termRow.alignment_case, 3);
  assert.equal(termRow.alignment_status, "fuzzy");
  assert.deepEqual(JSON.parse(termRow.languages), ["eng", "fra"]);
  assert.equal(termRow.payload.includes('"publications"'), false);
  assert.equal(JSON.parse(termRow.payload).languages.length, 2);

  assert.equal(usageInstances.length, 3);
  assert.deepEqual(
    usageInstances.map((instance) => instance.id),
    ["repeatability#0", "repeatability#1", "repeatability#2"],
  );
  assert.deepEqual(
    usageInstances.map((instance) => [instance.tc, instance.sc]),
    [
      ["TC8", "SC7"],
      ["TC5", "SC1"],
      [null, null],
    ],
  );
  assert.equal(usageInstances[0].consistency, "partial");
  assert.equal(usageInstances[0].lifecycle, "current");
  assert.equal(usageInstances[0].defined, 1);
  assert.equal(usageInstances[1].tc_sc, "TC5/SC1");
  assert.equal(usageInstances[2].edition, "vim-1993");
  assert.equal(usageInstances[0].tc_sc, "TC8/SC7");
  // Payload is the whole original publication instance.
  assert.equal(JSON.parse(usageInstances[0].payload).clause, "4.2");
});

test("normalizeTerm defers missing lifecycle to null and defaults missing consistency", () => {
  const external = FIXTURE_TERMS.find((term) => term.slug === "external-acceptance");
  const { usageInstances } = normalizeTerm(external);
  assert.equal(usageInstances[0].lifecycle, null);
  assert.equal(usageInstances[0].tc_sc, null);
  assert.equal(usageInstances[0].tc, null);
  assert.equal(usageInstances[0].sc, null);
  assert.equal(usageInstances[0].consistency, "pending");

  const withdrawn = normalizeTerm(FIXTURE_TERMS.find((term) => term.slug === "withdrawn-gauge"));
  assert.equal(withdrawn.usageInstances[0].withdrawn, 1);
  assert.equal(withdrawn.termRow.has_withdrawn, 1);
});

test("termLanguages adds fra only when the official concept carries French content", () => {
  assert.deepEqual(termLanguages({ official_concept: null }), ["eng"]);
  const repeatability = FIXTURE_TERMS.find((term) => term.slug === "repeatability");
  assert.deepEqual(termLanguages(repeatability), ["eng", "fra"]);
  const absoluteError = FIXTURE_TERMS.find((term) => term.slug === "absolute-error");
  assert.deepEqual(termLanguages(absoluteError), ["eng"]);
});

test("buildSearchText includes name, designations, identifier and definitions (normalized)", () => {
  const systeme = FIXTURE_TERMS.find((term) => term.slug === "systeme-international");
  const text = buildSearchText(systeme);
  assert.ok(text.includes("systeme"));
  assert.ok(text.includes("r100-1-2013-9"));
  assert.ok(text.includes("unite du systeme international d'unites; a;b"));
  const repeatability = buildSearchText(FIXTURE_TERMS.find((term) => term.slug === "repeatability"));
  assert.ok(repeatability.includes("o'brien"));
});

test("normalizeDataset rejects malformed input", () => {
  assert.throws(() => normalizeDataset({}), /JSON array/);
  assert.throws(() => normalizeDataset([{ slug: "" }]), /non-empty string slug/);
  assert.throws(
    () => normalizeDataset([{ slug: "dup", publications: [] }, { slug: "dup", publications: [] }]),
    /Duplicate term slug/,
  );
});

test("sqlLiteral quotes strings, doubles apostrophes and encodes numbers/null", () => {
  assert.equal(sqlLiteral("O'Brien"), "'O''Brien'");
  assert.equal(sqlLiteral("a;b\nc"), "'a;b\nc'");
  assert.equal(sqlLiteral(42), "42");
  assert.equal(sqlLiteral(null), "NULL");
  assert.equal(sqlLiteral(undefined), "NULL");
  assert.equal(sqlLiteral(true), "1");
  assert.throws(() => sqlLiteral(NaN), /non-finite/);
  assert.throws(() => sqlLiteral("a\u0000b"), /NUL byte/);
});

test("buildSql emits deletes + one insert per row and executes against schema.sql", () => {
  const dataset = normalizeDataset(FIXTURE_TERMS);
  const sql = buildSql(dataset);

  assert.ok(sql.startsWith("-- Generated by worker/scripts/ingest.mjs"));
  assert.ok(sql.indexOf("DELETE FROM usage_instances;") < sql.indexOf("DELETE FROM terms;"));
  assert.equal((sql.match(/INSERT INTO terms \(/g) ?? []).length, 7);
  assert.equal((sql.match(/INSERT INTO usage_instances \(/g) ?? []).length, 11);
  // Apostrophes are doubled, not dropped; semicolons stay inside their literal.
  assert.ok(sql.includes("O''Brien"));
  assert.ok(sql.includes("d''unités; a;b"));

  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA_SQL);
  db.exec(sql);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM terms").get().n, 7);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM usage_instances").get().n, 11);
  assert.equal(
    db.prepare("SELECT definition FROM usage_instances WHERE id = ?").get("systeme-international#0").definition,
    "unité du Système international d'unités; a;b",
  );
  // Re-applying the snapshots refreshes (DELETE + INSERT) without duplicating.
  db.exec(sql);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM terms").get().n, 7);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM usage_instances").get().n, 11);
});

test("resolvePaths honours G18_TERMS_JSON / G18_OUTPUT_DIR and defaults to repo paths", () => {
  const defaults = resolvePaths({});
  assert.equal(defaults.inputPath, resolve(WORKER_ROOT, "..", "web", "src", "data", "terms.json"));
  assert.equal(defaults.inputPath, DEFAULT_INPUT_PATH);
  assert.equal(defaults.outputDir, DEFAULT_OUTPUT_DIR);

  const overridden = resolvePaths({ G18_TERMS_JSON: "/tmp/in.json", G18_OUTPUT_DIR: "/tmp/out" });
  assert.equal(overridden.inputPath, "/tmp/in.json");
  assert.equal(overridden.outputDir, "/tmp/out");
});

test("ingest CLI reads G18_TERMS_JSON and writes deterministic SQL/JSON to G18_OUTPUT_DIR", () => {
  const dir = mkdtempSync(join(tmpdir(), "g18-ingest-test-"));
  const inputPath = join(dir, "terms.json");
  writeFileSync(inputPath, JSON.stringify(FIXTURE_TERMS));

  const outA = join(dir, "out-a");
  const outB = join(dir, "out-b");
  for (const outDir of [outA, outB]) {
    const run = spawnSync(process.execPath, [INGEST_SCRIPT], {
      encoding: "utf8",
      env: { ...process.env, G18_TERMS_JSON: inputPath, G18_OUTPUT_DIR: outDir },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /7 terms, 11 usage instances \(eng=7, fra=2\)/);
  }

  const jsonA = JSON.parse(readFileSync(join(outA, "g18-terms.json"), "utf8"));
  assert.equal(jsonA.schema, "oiml-g18-ingest/1");
  assert.equal(jsonA.meta.term_count, 7);
  assert.equal(jsonA.meta.usage_instance_count, 11);

  const sqlA = readFileSync(join(outA, "g18-terms.sql"), "utf8");
  assert.equal((sqlA.match(/INSERT INTO terms \(/g) ?? []).length, 7);
  // Deterministic: a second run into a different directory is byte-identical.
  assert.equal(sqlA, readFileSync(join(outB, "g18-terms.sql"), "utf8"));
  assert.equal(
    readFileSync(join(outA, "g18-terms.json"), "utf8"),
    readFileSync(join(outB, "g18-terms.json"), "utf8"),
  );
});

test("ingest CLI fails loudly on non-array input", () => {
  const dir = mkdtempSync(join(tmpdir(), "g18-ingest-bad-"));
  const inputPath = join(dir, "terms.json");
  writeFileSync(inputPath, JSON.stringify({ not: "an array" }));
  const run = spawnSync(process.execPath, [INGEST_SCRIPT], {
    encoding: "utf8",
    env: { ...process.env, G18_TERMS_JSON: inputPath, G18_OUTPUT_DIR: join(dir, "out") },
  });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /Expected a JSON array of terms/);
});
