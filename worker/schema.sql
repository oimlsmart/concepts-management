-- G 18 term-usage registry — D1 (SQLite) schema.
--
-- Apply before loading an ingest snapshot:
--   wrangler d1 execute DB --file schema.sql --local     # local dev
--   wrangler d1 execute DB --file schema.sql --remote    # deployed
--
-- Then apply the generated snapshot from worker/scripts/ingest.mjs
-- (default output worker/dist/g18-terms.sql), which refreshes both tables.

CREATE TABLE IF NOT EXISTS terms (
  slug TEXT PRIMARY KEY,
  identifier TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  name_normalized TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '',
  primary_edition TEXT,
  editions_present TEXT NOT NULL DEFAULT '[]',   -- JSON array of edition slugs
  pub_count INTEGER NOT NULL DEFAULT 0,
  distinct_def_count INTEGER NOT NULL DEFAULT 0,
  pub_ids TEXT NOT NULL DEFAULT '[]',            -- JSON array of publication ids
  tc_scs TEXT NOT NULL DEFAULT '[]',             -- JSON array of TC/SC values
  has_withdrawn INTEGER NOT NULL DEFAULT 0,      -- 0/1
  alignment_case INTEGER,
  alignment_status TEXT,
  languages TEXT NOT NULL DEFAULT '["eng"]',     -- JSON array of ISO 639-3 codes
  search_text TEXT NOT NULL DEFAULT '',          -- normalized searchable text
  payload TEXT NOT NULL DEFAULT '{}'             -- JSON: term record without publications
);

CREATE TABLE IF NOT EXISTS usage_instances (
  id TEXT PRIMARY KEY,                           -- "<term-slug>#<position>"
  term_slug TEXT NOT NULL REFERENCES terms(slug) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,           -- source order within the term
  edition TEXT,
  publication_id TEXT,
  publication TEXT,
  tc_sc TEXT,
  tc TEXT,                                       -- "TC5" from "TC5/SC1"; NULL for no attribution
  sc TEXT,                                       -- "SC1" from "TC5/SC1"; NULL when none
  year INTEGER,
  clause TEXT,
  link TEXT,
  g18_entry TEXT,
  definition TEXT,
  lifecycle TEXT,                                -- current | retired | withdrawn | NULL (unknown)
  consistency TEXT NOT NULL DEFAULT 'pending',   -- ok | partial | ko | pending
  consistency_reason TEXT,
  defined INTEGER NOT NULL DEFAULT 0,            -- 0/1
  withdrawn INTEGER NOT NULL DEFAULT 0,          -- 0/1
  payload TEXT NOT NULL DEFAULT '{}'             -- JSON: full original usage instance
);

CREATE INDEX IF NOT EXISTS idx_usage_instances_term ON usage_instances(term_slug);
CREATE INDEX IF NOT EXISTS idx_usage_instances_edition ON usage_instances(edition);
CREATE INDEX IF NOT EXISTS idx_usage_instances_tc ON usage_instances(tc);
CREATE INDEX IF NOT EXISTS idx_usage_instances_sc ON usage_instances(sc);
CREATE INDEX IF NOT EXISTS idx_usage_instances_consistency ON usage_instances(consistency);
CREATE INDEX IF NOT EXISTS idx_usage_instances_lifecycle ON usage_instances(lifecycle);
CREATE INDEX IF NOT EXISTS idx_terms_kind ON terms(kind);
CREATE INDEX IF NOT EXISTS idx_terms_alignment_status ON terms(alignment_status);
