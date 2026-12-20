import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalLanguage,
  escapeLike,
  isCombinedTcValue,
  normalizeEdition,
  normalizeTcValue,
  normalizeText,
  parseSearchParams,
  RequestValidationError,
  tcScParts,
  tokenizeQuery,
  DEFAULT_LIMIT,
  MAX_LIMIT,
} from "../src/query.ts";

test("normalizeText folds diacritics, case and whitespace", () => {
  assert.equal(normalizeText("Système International"), "systeme international");
  assert.equal(normalizeText("  ÉTALON   DE RÉFÉRENCE "), "etalon de reference");
  assert.equal(normalizeText(null), "");
  assert.equal(normalizeText(undefined), "");
});

test("tokenizeQuery splits, normalizes and de-duplicates tokens", () => {
  assert.deepEqual(tokenizeQuery("  Repeatability  CONDITIONS "), ["repeatability", "conditions"]);
  assert.deepEqual(tokenizeQuery("repeatability repeatability"), ["repeatability"]);
  assert.deepEqual(tokenizeQuery("   "), []);
  assert.deepEqual(tokenizeQuery("Système"), ["systeme"]);
});

test("escapeLike escapes SQL LIKE metacharacters and the escape char", () => {
  assert.equal(escapeLike("50%_off\\x"), "50\\%\\_off\\\\x");
  assert.equal(escapeLike("plain"), "plain");
});

test("canonicalLanguage maps ISO 639-1, ISO 639-3 and BCP 47 to ISO 639-3", () => {
  assert.equal(canonicalLanguage("en"), "eng");
  assert.equal(canonicalLanguage("eng"), "eng");
  assert.equal(canonicalLanguage("en-US"), "eng");
  assert.equal(canonicalLanguage("en_US"), "eng");
  assert.equal(canonicalLanguage("fr"), "fra");
  assert.equal(canonicalLanguage("fra"), "fra");
  assert.equal(canonicalLanguage("fr-CA"), "fra");
  assert.equal(canonicalLanguage("DE"), "de");
  assert.equal(canonicalLanguage("  "), "");
});

test("normalizeEdition maps 202x case-insensitively and lowercases vocabulary editions", () => {
  assert.equal(normalizeEdition("202x"), "202X");
  assert.equal(normalizeEdition("202X"), "202X");
  assert.equal(normalizeEdition("2010"), "2010");
  assert.equal(normalizeEdition("VIM-2013"), "vim-2013");
  assert.equal(normalizeEdition("  "), "");
});

test("normalizeTcValue uppercases and trims", () => {
  assert.equal(normalizeTcValue(" tc5 "), "TC5");
  assert.equal(normalizeTcValue("tc5/sc1"), "TC5/SC1");
});

test("tcScParts splits tc_sc values into TC and SC", () => {
  assert.deepEqual(tcScParts("TC5/SC1"), { tc: "TC5", sc: "SC1" });
  assert.deepEqual(tcScParts("TC8"), { tc: "TC8", sc: null });
  assert.deepEqual(tcScParts("BIML"), { tc: "BIML", sc: null });
  assert.deepEqual(tcScParts("OIML-CS/SC7"), { tc: "OIML-CS", sc: "SC7" });
  assert.deepEqual(tcScParts(""), { tc: null, sc: null });
  assert.deepEqual(tcScParts(null), { tc: null, sc: null });
  assert.deepEqual(tcScParts("  tc5/sc1  "), { tc: "TC5", sc: "SC1" });
});

test("isCombinedTcValue detects full TC/SC values", () => {
  assert.equal(isCombinedTcValue("TC5/SC1"), true);
  assert.equal(isCombinedTcValue("TC5"), false);
});

test("parseSearchParams applies defaults and normalizes values", () => {
  const query = parseSearchParams(
    new URLSearchParams(
      "q=  absolute error &edition=202x&tc=tc5/sc1&sc=sc1&language=fr-CA&consistency=OK&status=Withdrawn&kind=Defined_In_Vim&limit=10&offset=5",
    ),
  );
  assert.deepEqual(query, {
    q: "absolute error",
    edition: "202X",
    tc: "TC5/SC1",
    sc: "SC1",
    language: "fra",
    consistency: "ok",
    status: "withdrawn",
    kind: "defined_in_vim",
    limit: 10,
    offset: 5,
  });
});

test("parseSearchParams ignores empty parameters and defaults limit/offset", () => {
  const query = parseSearchParams(new URLSearchParams("q=&edition=&limit=&offset="));
  assert.deepEqual(query, { limit: DEFAULT_LIMIT, offset: 0 });
  assert.equal(DEFAULT_LIMIT, 50);
});

test("parseSearchParams clamps limit to MAX_LIMIT", () => {
  const query = parseSearchParams(new URLSearchParams("limit=9999"));
  assert.equal(query.limit, MAX_LIMIT);
  assert.equal(MAX_LIMIT, 200);
});

test("parseSearchParams rejects invalid limit/offset and enum values", () => {
  for (const bad of ["limit=0", "limit=-1", "limit=abc", "limit=1.5", "offset=-1", "offset=abc"]) {
    assert.throws(() => parseSearchParams(new URLSearchParams(bad)), RequestValidationError, bad);
  }
  assert.throws(
    () => parseSearchParams(new URLSearchParams("consistency=verified")),
    RequestValidationError,
  );
  assert.throws(
    () => parseSearchParams(new URLSearchParams("status=historic")),
    RequestValidationError,
  );
});

test("parseSearchParams accepts the MCP-style ParamSource adapter", () => {
  const source = {
    get(name) {
      return { q: "repeat", consistency: "ko", limit: 5 }[name] !== undefined
        ? String({ q: "repeat", consistency: "ko", limit: 5 }[name])
        : null;
    },
  };
  const query = parseSearchParams(source);
  assert.equal(query.q, "repeat");
  assert.equal(query.consistency, "ko");
  assert.equal(query.limit, 5);
});
