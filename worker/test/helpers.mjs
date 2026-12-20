/**
 * Test helpers: an in-memory SQLite database loaded from the real
 * schema.sql + the ingest-generated SQL for FIXTURE_TERMS, wrapped in a
 * tiny D1-compatible shim, plus a fetch() helper that drives the real
 * Worker fetch handler (src/index.ts).
 *
 * Uses Node's built-in `node:sqlite` — no external dependencies.
 */

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { buildSql, normalizeDataset } from "../scripts/ingest.mjs";
import { FIXTURE_TERMS } from "./fixtures.mjs";
import worker from "../src/index.ts";

const WORKER_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA_SQL = readFileSync(join(WORKER_ROOT, "schema.sql"), "utf8");

export function fixtureDataset() {
  return normalizeDataset(FIXTURE_TERMS);
}

export function createFixtureDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA_SQL);
  db.exec(buildSql(fixtureDataset()));
  return db;
}

/** Wrap a node:sqlite DatabaseSync in the minimal D1 surface the worker uses. */
export function sqliteD1(db) {
  return {
    prepare(sql) {
      let bound = [];
      const statement = {
        bind(...values) {
          bound = values;
          return statement;
        },
        async all() {
          const prepared = db.prepare(sql);
          const results = bound.length > 0 ? prepared.all(...bound) : prepared.all();
          return { results, success: true, meta: {} };
        },
        async first(column) {
          const prepared = db.prepare(sql);
          const row = bound.length > 0 ? prepared.get(...bound) : prepared.get();
          if (row === undefined || row === null) return null;
          if (column !== undefined) return row[column] ?? null;
          return row;
        },
        async run() {
          const prepared = db.prepare(sql);
          return bound.length > 0 ? prepared.run(...bound) : prepared.run();
        },
      };
      return statement;
    },
  };
}

export function createFixtureEnv(db = createFixtureDb()) {
  return { DB: sqliteD1(db) };
}

export async function fetchWorker(env, path, init) {
  const request = new Request(`http://localhost:8787${path}`, init);
  return worker.fetch(request, env);
}

export async function fetchJson(env, path, init) {
  const response = await fetchWorker(env, path, init);
  const body = await response.json();
  return { response, body };
}

export function postJson(env, path, body) {
  return fetchWorker(env, path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
