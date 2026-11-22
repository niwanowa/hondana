import { failureKind } from "./load.js";

const SAVE_ERROR = "保存できませんでした。通信状況を確認して、もう一度試してください。";
const AUTH_ERROR = "ログインの有効期限が切れたようです。ページを開き直してください。";

// Today's date in Japan as "YYYY-MM-DD", whatever the device time zone is.
export function todayInTokyo(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

// "2026-11-22" → "2026年11月22日"
export function formatFinishedOn(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof value === "string" ? value : "");
  if (!match) return "";
  return `${Number(match[1])}年${Number(match[2])}月${Number(match[3])}日`;
}

// Returns a new array with one book's finishedOn replaced.
export function withFinishedOn(books, id, finishedOn) {
  if (!Array.isArray(books)) return [];
  return books.map((book) => (book && book.id === id ? { ...book, finishedOn } : book));
}

// PATCH /api/books/:id. Resolves to { ok: true, finishedOn } or
// { ok: false, message, auth }. Never throws.
export async function saveFinishedOn(id, finishedOn, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(`/api/books/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ finishedOn }),
      redirect: "manual",
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, auth: false, message: SAVE_ERROR };
  }
  // 401/403, an Access redirect, or a 200 that is not JSON (a login page).
  if (failureKind(response) === "auth") return { ok: false, auth: true, message: AUTH_ERROR };
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload && typeof payload.error === "string" && payload.error ? payload.error : SAVE_ERROR;
    return { ok: false, auth: false, message };
  }
  const saved = payload && (payload.finishedOn === null || typeof payload.finishedOn === "string")
    ? payload.finishedOn
    : finishedOn;
  return { ok: true, finishedOn: saved };
}
