// Helpers for the 読了 (finished reading) feature. A book is read when the
// Notion date property 読了日 is set; the snapshot carries it as `finishedOn`
// ("YYYY-MM-DD" or null). Everything here is pure so it can be tested alone.

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})(?:$|T)/;
const COMPACT_ID = /^[0-9a-f]{32}$/;
const DASHED_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function daysInMonth(year, month) {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

// True only for a real calendar date written exactly as YYYY-MM-DD
// (so 2026-02-31, 2026-1-5 and 2026-01-01T00:00 are all false).
export function isCalendarDate(value) {
  if (typeof value !== "string") return false;
  const match = DATE_ONLY.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month);
}

// Notion date `start` → "YYYY-MM-DD" or null. A datetime keeps the calendar
// date it was written with (the part before "T").
export function dateOnly(value) {
  if (typeof value !== "string") return null;
  const match = DATE_PREFIX.exec(value.trim());
  if (!match) return null;
  return isCalendarDate(match[1]) ? match[1] : null;
}

// Accepts a Notion page id as 32 hex characters (the page URL slug, which
// production snapshots use) or as a dashed UUID, in either case. Returns the
// dashed lowercase form the Notion API expects, or "" when it is neither.
export function normalizePageId(value) {
  if (typeof value !== "string") return "";
  const id = value.trim().toLowerCase();
  if (DASHED_ID.test(id)) return id;
  if (!COMPACT_ID.test(id)) return "";
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

// Parses the PATCH body. Exactly one key, `finishedOn`, is allowed:
//   "YYYY-MM-DD" → set 読了日
//   null or ""   → clear 読了日 ("" is what an emptied <input type=date> gives)
// A missing key is an error, so `{}` never clears a date by accident.
export function parseFinishedOnInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false };
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "finishedOn") return { ok: false };
  const value = body.finishedOn;
  if (value === null || value === "") return { ok: true, value: null };
  if (isCalendarDate(value)) return { ok: true, value };
  return { ok: false };
}

// Notion property payload for PATCH /v1/pages/{id}.
export function finishedOnProperty(value) {
  return { 読了日: { date: value ? { start: value } : null } };
}
