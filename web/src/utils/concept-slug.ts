import termsSlim from "@/data/terms-slim.json";

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const slugByDesignation = new Map<string, string>();
const slugByIdentifier = new Map<string, string>();
for (const term of termsSlim as Array<Record<string, any>>) {
  const keys = new Set<string>();
  if (typeof term.name === "string") keys.add(normalize(term.name));
  if (typeof term.identifier === "string") keys.add(normalize(term.identifier));
  for (const designation of term.designations ?? []) {
    if (typeof designation?.text === "string") keys.add(normalize(designation.text));
  }
  for (const key of keys) {
    if (key && !slugByDesignation.has(key)) slugByDesignation.set(key, String(term.slug));
  }
  if (typeof term.identifier === "string" && !slugByIdentifier.has(normalize(term.identifier))) {
    slugByIdentifier.set(normalize(term.identifier), String(term.slug));
  }
}

export function conceptSlugFor(designation: string, identifier?: string | null): string | null {
  if (identifier) {
    const byId = slugByIdentifier.get(normalize(identifier));
    if (byId) return byId;
  }
  return slugByDesignation.get(normalize(designation)) ?? null;
}
