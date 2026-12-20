/**
 * JSON-LD serialization for the G 18 term-usage registry Worker.
 *
 * Content negotiation (`Accept: application/ld+json` or `?format=jsonld`)
 * serves these documents instead of the plain JSON envelopes.
 *
 * Mapping (v1, provisional pending the D2.1 vocabulary-graph alignment):
 *  - a G 18 term is a skos:Concept;
 *  - preferred designations -> skos:prefLabel, other expressions ->
 *    skos:altLabel, symbols -> g18:symbol, abbreviations -> g18:abbreviation;
 *  - the linked VIM/VIML official definition -> skos:definition;
 *  - each usage instance -> g18:UsageInstance with publication, edition,
 *    clause, TC/SC, consistency verdict + reason and lifecycle.
 *
 * The g18: namespace is provisional (https://www.oimlsmart.org/ns/g18#).
 * Labels are tagged en: the G 18 corpus is English-only.
 */

import type { Designation, TermRecord, TermSummary, SearchResult, UsageInstance } from "./types.ts";

export const G18_NAMESPACE = "https://www.oimlsmart.org/ns/g18#";

export const JSONLD_CONTEXT: Record<string, string> = {
  skos: "http://www.w3.org/2004/02/skos/core#",
  dcterms: "http://purl.org/dc/terms/",
  schema: "https://schema.org/",
  g18: G18_NAMESPACE,
};

export function termIri(baseUrl: string, slug: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/v1/terms/${encodeURIComponent(slug)}`;
}

function langValue(text: string): { "@value": string; "@language": string } {
  return { "@value": text, "@language": "en" };
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function addIfPresent(target: Record<string, unknown>, key: string, value: unknown): void {
  if (value === null || value === undefined) return;
  if (typeof value === "string" && value === "") return;
  target[key] = value;
}

function buildUsageInstanceJsonLd(instance: UsageInstance): Record<string, unknown> {
  const node: Record<string, unknown> = { "@type": "g18:UsageInstance" };
  addIfPresent(node, "g18:instanceId", asNonEmptyString(instance.id));
  addIfPresent(node, "g18:publication", asNonEmptyString(instance.publication));
  addIfPresent(node, "g18:publicationId", asNonEmptyString(instance.publication_id));
  addIfPresent(node, "g18:edition", asNonEmptyString(instance.edition));
  addIfPresent(node, "g18:clause", asNonEmptyString(instance.clause));
  addIfPresent(node, "g18:tcSc", asNonEmptyString(instance.tc_sc));
  addIfPresent(node, "g18:consistency", asNonEmptyString(instance.consistency));
  addIfPresent(node, "g18:consistencyReason", asNonEmptyString(instance.consistency_reason));
  addIfPresent(node, "g18:lifecycle", asNonEmptyString(instance.lifecycle));
  addIfPresent(node, "g18:definition", asNonEmptyString(instance.definition));
  addIfPresent(node, "g18:entry", asNonEmptyString(instance.g18_entry));
  if (instance.withdrawn === true) node["g18:withdrawn"] = true;
  const link = asNonEmptyString(instance.link);
  if (link) node["schema:url"] = { "@id": link };
  return node;
}

export function buildTermJsonLd(term: TermRecord, baseUrl: string): Record<string, unknown> {
  const preferred: string[] = [];
  const alternate: string[] = [];
  const symbols: string[] = [];
  const abbreviations: string[] = [];

  for (const designation of (term.designations ?? []) as Designation[]) {
    const text = asNonEmptyString(designation?.text);
    if (!text) continue;
    if (designation.type === "symbol") symbols.push(text);
    else if (designation.type === "abbreviation") abbreviations.push(text);
    else if (designation.status === "preferred") preferred.push(text);
    else alternate.push(text);
  }

  const prefLabels = preferred.length > 0 ? preferred : [term.name];
  // Keep the canonical term name discoverable as an alternate label when it
  // is not already one of the preferred designations.
  if (!prefLabels.includes(term.name)) alternate.push(term.name);

  const doc: Record<string, unknown> = {
    "@context": JSONLD_CONTEXT,
    "@id": termIri(baseUrl, term.slug),
    "@type": "skos:Concept",
  };

  const identifier = asNonEmptyString(term.identifier);
  if (identifier) {
    doc["dcterms:identifier"] = identifier;
    doc["skos:notation"] = identifier;
  }
  doc["skos:prefLabel"] = uniqueStrings(prefLabels).map(langValue);
  const altLabels = uniqueStrings(alternate.filter((text) => !prefLabels.includes(text)));
  if (altLabels.length > 0) doc["skos:altLabel"] = altLabels.map(langValue);
  if (symbols.length > 0) doc["g18:symbol"] = uniqueStrings(symbols);
  if (abbreviations.length > 0) doc["g18:abbreviation"] = uniqueStrings(abbreviations);

  const official = term.official_concept;
  if (official && typeof official === "object") {
    const definitionText = asNonEmptyString(official.definition_text);
    if (definitionText) doc["skos:definition"] = [langValue(definitionText)];
    const url = asNonEmptyString(official.url);
    if (url) doc["g18:officialConcept"] = { "@id": url };
  }

  const editions = (term.editions_present ?? []).filter((value) => typeof value === "string");
  if (editions.length > 0) doc["g18:edition"] = editions;
  if (term.kind) doc["g18:kind"] = term.kind;
  if (Array.isArray(term.languages) && term.languages.length > 0) {
    doc["g18:languages"] = term.languages;
  }
  if (typeof term.primary_edition === "string" && term.primary_edition !== "") {
    doc["g18:primaryEdition"] = term.primary_edition;
  }

  const alignment =
    term.alignment && typeof term.alignment === "object"
      ? (term.alignment as Record<string, unknown>)
      : null;
  const alignmentStatus =
    typeof alignment?.alignment === "string"
      ? alignment.alignment
      : typeof term.alignment_status === "string"
        ? term.alignment_status
        : null;
  if (alignmentStatus !== null && alignmentStatus !== "") {
    doc["g18:alignmentStatus"] = alignmentStatus;
  }
  const alignmentCase =
    typeof alignment?.case === "number"
      ? alignment.case
      : typeof term.alignment_case === "number"
        ? term.alignment_case
        : null;
  if (alignmentCase !== null) doc["g18:alignmentCase"] = alignmentCase;

  const instances = term.usage_instances ?? [];
  if (instances.length > 0) {
    doc["g18:usageInstance"] = instances.map(buildUsageInstanceJsonLd);
  }

  return doc;
}

function summaryItemJsonLd(summary: TermSummary, baseUrl: string): Record<string, unknown> {
  return {
    "@id": termIri(baseUrl, summary.slug),
    "@type": "skos:Concept",
    "dcterms:identifier": summary.identifier,
    "skos:prefLabel": langValue(summary.name),
    "g18:kind": summary.kind,
  };
}

export function buildTermListJsonLd(
  result: SearchResult,
  idUrl: string,
  baseUrl: string,
): Record<string, unknown> {
  return {
    "@context": JSONLD_CONTEXT,
    "@id": idUrl,
    "@type": "schema:ItemList",
    "schema:numberOfItems": result.total,
    "schema:itemListElement": result.terms.map((summary, index) => ({
      "@type": "schema:ListItem",
      "schema:position": result.offset + index + 1,
      item: summaryItemJsonLd(summary, baseUrl),
    })),
  };
}
