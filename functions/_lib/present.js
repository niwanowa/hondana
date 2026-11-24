import { volumeCount } from "./volumes.js";

// A shelf row can carry one face (accounts, 持っている巻, 作品URL, 表紙) plus
// optional per-account holdings. Kindle imports merge into an existing DMM row
// and leave the DMM URL and cover in place, while 持っている巻 becomes the
// union — which, because DMM rows are stored blank, is the Kindle text. The
// screen should show the holding that owns more volumes, including its link.

function cleanList(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === "string" && item.length > 0);
}

function normalizeHolding(value) {
  if (!value || typeof value !== "object") return null;
  const account = typeof value.account === "string" ? value.account.trim() : "";
  if (!account) return null;
  return {
    account,
    volumes: typeof value.volumes === "string" ? value.volumes : "",
    url: typeof value.url === "string" ? value.url : "",
    cover: typeof value.cover === "string" ? value.cover : "",
    stores: cleanList(value.stores),
  };
}

function withoutHoldings(book) {
  if (!book || typeof book !== "object" || !Object.hasOwn(book, "holdings")) return book;
  const rest = { ...book };
  delete rest.holdings;
  return rest;
}

function faceFrom(book, holding) {
  return {
    ...withoutHoldings(book),
    accounts: [holding.account],
    stores: holding.stores,
    volumes: holding.volumes,
    url: holding.url,
    cover: holding.cover || (typeof book.cover === "string" ? book.cover : ""),
  };
}

// Pick the holding with strictly more readable volumes.
// - Unreadable text (blank, "上巻") is unknown, not zero. A known count of 1
//   or more beats unknown. Two unknowns are not a decision.
// - "20巻" is one volume. "1〜15巻" and "1-12" are ranges. "2.5" is one volume.
// - The same count is a tie: keep every tied account, and keep the link that
//   already matches the row's 作品URL (otherwise the first tied holding).
// - One account, or no holdings, leaves the row unchanged.
export function presentBook(book) {
  if (!book || typeof book !== "object") return book;
  const list = Array.isArray(book.holdings) ? book.holdings.map(normalizeHolding).filter(Boolean) : [];
  if (list.length < 2) return withoutHoldings(book);

  const scored = list.map((holding) => ({ holding, count: volumeCount(holding.volumes) }));
  const known = scored.filter((item) => item.count !== null && item.count > 0);
  if (known.length === 0) return withoutHoldings(book);

  const max = Math.max(...known.map((item) => item.count));
  const winners = known.filter((item) => item.count === max);
  if (winners.length === 1) return faceFrom(book, winners[0].holding);

  const accounts = [];
  for (const item of winners) {
    if (!accounts.includes(item.holding.account)) accounts.push(item.holding.account);
  }
  const currentUrl = typeof book.url === "string" ? book.url : "";
  const matched = winners.find((item) => item.holding.url && item.holding.url === currentUrl);
  const face = matched ? matched.holding : winners[0].holding;
  return {
    ...withoutHoldings(book),
    accounts,
    stores: face.stores.length ? face.stores : cleanList(book.stores),
    volumes: face.volumes,
    url: face.url || currentUrl,
    cover: face.cover || (typeof book.cover === "string" ? book.cover : ""),
  };
}

export function presentBooks(books) {
  if (!Array.isArray(books)) return books;
  return books.map(presentBook);
}
