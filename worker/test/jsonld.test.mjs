import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTermJsonLd,
  buildTermListJsonLd,
  JSONLD_CONTEXT,
  termIri,
} from "../src/jsonld.ts";

const repeatability = {
  slug: "repeatability",
  identifier: "d22-1991-14",
  name: "repeatability",
  kind: "defined_in_vim",
  designations: [
    { type: "expression", status: "preferred", text: "repeatability" },
    { type: "expression", status: "admitted", text: "Repeatability" },
    { type: "symbol", status: "preferred", text: "R" },
    { type: "abbreviation", status: "preferred", text: "rep." },
  ],
  official_concept: {
    id: "5.27",
    url: "https://www.oimlsmart.org/vocab/dataset/vim-1993/concept/5.27",
    definition_text: "ability of a measuring instrument to provide closely similar indications",
  },
  editions_present: ["2010", "202X"],
  primary_edition: "complete",
  languages: ["eng", "fra"],
  alignment: { case: 3, alignment: "fuzzy" },
  usage_instances: [
    {
      id: "repeatability#0",
      edition: "202X",
      publication: "OIML R 76-1:2006",
      publication_id: "OIML R 76-1:2006",
      tc_sc: "TC8/SC7",
      clause: "4.2",
      link: "https://www.oiml.org/en/files/pdf_r/r076-1-e06.pdf",
      g18_entry: "r76-1-2006-12",
      definition: "measurement precision under repeatability conditions",
      consistency: "partial",
      consistency_reason: "Adds a qualifier.",
      lifecycle: "current",
      withdrawn: false,
    },
    {
      id: "repeatability#1",
      edition: "2010",
      publication: "OIML R 15:1977",
      clause: null,
      link: null,
      definition: "",
      consistency: "ok",
      lifecycle: "withdrawn",
      withdrawn: true,
    },
  ],
};

test("termIri builds an encoded dereferenceable URL", () => {
  assert.equal(termIri("https://example.org/", "repeatability"), "https://example.org/v1/terms/repeatability");
  assert.equal(termIri("https://example.org", "a b"), "https://example.org/v1/terms/a%20b");
});

test("buildTermJsonLd maps a term to skos:Concept plus g18 usage instances", () => {
  const doc = buildTermJsonLd(repeatability, "https://example.org");
  assert.deepEqual(doc["@context"], JSONLD_CONTEXT);
  assert.equal(doc["@id"], "https://example.org/v1/terms/repeatability");
  assert.equal(doc["@type"], "skos:Concept");
  assert.equal(doc["dcterms:identifier"], "d22-1991-14");
  assert.equal(doc["skos:notation"], "d22-1991-14");
  assert.deepEqual(doc["skos:prefLabel"], [{ "@value": "repeatability", "@language": "en" }]);
  assert.deepEqual(doc["skos:altLabel"], [{ "@value": "Repeatability", "@language": "en" }]);
  assert.deepEqual(doc["g18:symbol"], ["R"]);
  assert.deepEqual(doc["g18:abbreviation"], ["rep."]);
  assert.equal(doc["skos:definition"].length, 1);
  assert.equal(doc["g18:officialConcept"]["@id"].endsWith("/concept/5.27"), true);
  assert.deepEqual(doc["g18:edition"], ["2010", "202X"]);
  assert.equal(doc["g18:kind"], "defined_in_vim");
  assert.deepEqual(doc["g18:languages"], ["eng", "fra"]);
  assert.equal(doc["g18:primaryEdition"], "complete");
  assert.equal(doc["g18:alignmentStatus"], "fuzzy");
  assert.equal(doc["g18:alignmentCase"], 3);
  assert.equal(doc["g18:usageInstance"].length, 2);
  const [first, second] = doc["g18:usageInstance"];
  assert.equal(first["@type"], "g18:UsageInstance");
  assert.equal(first["g18:instanceId"], "repeatability#0");
  assert.equal(first["g18:publication"], "OIML R 76-1:2006");
  assert.equal(first["g18:publicationId"], "OIML R 76-1:2006");
  assert.equal(first["g18:edition"], "202X");
  assert.equal(first["g18:clause"], "4.2");
  assert.equal(first["g18:tcSc"], "TC8/SC7");
  assert.equal(first["g18:consistency"], "partial");
  assert.equal(first["g18:consistencyReason"], "Adds a qualifier.");
  assert.equal(first["g18:lifecycle"], "current");
  assert.equal(first["schema:url"]["@id"], "https://www.oiml.org/en/files/pdf_r/r076-1-e06.pdf");
  assert.equal("g18:withdrawn" in first, false);
  // Empty / null fields are omitted, withdrawn true is preserved.
  assert.equal("g18:clause" in second, false);
  assert.equal("g18:definition" in second, false);
  assert.equal("schema:url" in second, false);
  assert.equal(second["g18:withdrawn"], true);
});

test("buildTermJsonLd falls back to the term name when no preferred designation exists", () => {
  const doc = buildTermJsonLd(
    {
      slug: "bare",
      identifier: "",
      name: "bare term",
      designations: [],
      kind: "oiml_original",
      official_concept: null,
      editions_present: [],
      primary_edition: null,
      latest_check: null,
      suggested_actions: [],
      related: [],
      languages: ["eng"],
    },
    "https://example.org",
  );
  assert.deepEqual(doc["skos:prefLabel"], [{ "@value": "bare term", "@language": "en" }]);
  assert.equal("dcterms:identifier" in doc, false);
  assert.equal("g18:usageInstance" in doc, false);
  assert.equal("g18:officialConcept" in doc, false);
});

test("buildTermListJsonLd wraps summaries in a schema:ItemList", () => {
  const result = {
    total: 7,
    limit: 2,
    offset: 2,
    terms: [
      {
        slug: "biml-bureau",
        identifier: "01234",
        name: "BIML",
        kind: "oiml_original",
        editions_present: ["2010"],
        primary_edition: "complete",
        pub_count: 1,
        distinct_def_count: 1,
        pub_ids: ["OIML B 3:2016"],
        tc_scs: ["BIML"],
        languages: ["eng"],
        has_withdrawn: false,
        alignment_case: 5,
        alignment_status: "none",
        designations: [],
      },
    ],
    facets: {},
  };
  const doc = buildTermListJsonLd(result, "https://example.org/v1/terms", "https://example.org");
  assert.equal(doc["@type"], "schema:ItemList");
  assert.equal(doc["@id"], "https://example.org/v1/terms");
  assert.equal(doc["schema:numberOfItems"], 7);
  assert.equal(doc["schema:itemListElement"].length, 1);
  const item = doc["schema:itemListElement"][0];
  assert.equal(item["@type"], "schema:ListItem");
  assert.equal(item["schema:position"], 3);
  assert.equal(item.item["@id"], "https://example.org/v1/terms/biml-bureau");
  assert.equal(item.item["@type"], "skos:Concept");
  assert.deepEqual(item.item["skos:prefLabel"], { "@value": "BIML", "@language": "en" });
});
