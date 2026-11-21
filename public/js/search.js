export function normalizeSearch(value) {
  return String(value ?? "").normalize("NFKC").toLocaleLowerCase("ja");
}

export function matchesQuery(book, query) {
  const needle = normalizeSearch(query).trim();
  if (!needle) return true;
  const haystack = normalizeSearch(`${book?.title ?? ""} ${book?.author ?? ""}`);
  return haystack.includes(needle);
}
