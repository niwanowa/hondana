export function filterByKind(books, kind) {
  if (!Array.isArray(books)) return [];
  if (!kind || kind === "全部") return books.slice();
  return books.filter((book) => book.kind === kind);
}

// Read = Notion 読了日 is set (finishedOn "YYYY-MM-DD"). 状態 is not consulted.
export function isFinished(book) {
  return Boolean(book) && typeof book.finishedOn === "string" && book.finishedOn.length > 0;
}

export function hasFinished(books) {
  return Array.isArray(books) && books.some(isFinished);
}

export function excludeFinished(books, enabled) {
  if (!Array.isArray(books)) return [];
  if (!enabled) return books.slice();
  return books.filter((book) => !isFinished(book));
}

// When more than one candidate exists, never return the current book.
export function pickDifferent(books, currentId, random = Math.random) {
  if (!Array.isArray(books) || books.length === 0) return null;
  const others = books.filter((book) => book.id !== currentId);
  const pool = others.length > 0 ? others : books;
  const roll = typeof random === "function" ? random() : 0;
  const value = Number.isFinite(roll) ? roll : 0;
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(value * pool.length)));
  return pool[index];
}
