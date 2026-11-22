// Rules for store importers (Kindle / DMM) that update the Notion shelf.
// The importers themselves live outside this public repository; they import
// this module so the rule is written and tested in one place.
//
// Rule: when an import increases the owned volumes (持っている巻) of a work,
// clear its 読了日. A new volume means the work is unread again. The importer
// writes `読了日: { date: null }` to the Notion row, and later snapshots carry
// `finishedOn: null`.
//
// 持っている巻 is free text, so the comparison is conservative: if either side
// cannot be read as volume numbers, nothing is cleared (losing a real 読了日 is
// worse than leaving one in place).

const RANGE = /(\d+)\s*[〜~\-‐–—ー]\s*(\d+)/g;
const ALL = /全\s*(\d+)\s*(?:巻|冊)/g;
// Numbers that are editions, years, dates or printings, not volumes.
const NOT_VOLUME = /\d+\s*(?:版|年|月|日|刷)/g;
const MAX_VOLUME = 9999;
const MAX_RANGE = 2000;

function addRange(set, low, high) {
  if (!Number.isInteger(low) || !Number.isInteger(high)) return;
  if (low < 0 || high > MAX_VOLUME || high < low || high - low > MAX_RANGE) return;
  for (let volume = low; volume <= high; volume += 1) set.add(volume);
}

// "1〜3巻、5巻" → Set {1, 2, 3, 5}; "全5巻" → Set {1..5}. Returns null when the
// text holds no volume numbers at all (blank, "上巻", "第2版" …).
export function parseVolumes(text) {
  if (typeof text !== "string") return null;
  let rest = text.normalize("NFKC").replace(NOT_VOLUME, " ");
  const volumes = new Set();
  rest = rest.replace(ALL, (_, count) => {
    addRange(volumes, 1, Number(count));
    return " ";
  });
  rest = rest.replace(RANGE, (_, low, high) => {
    addRange(volumes, Number(low), Number(high));
    return " ";
  });
  for (const match of rest.matchAll(/\d+/g)) {
    const volume = Number(match[0]);
    if (volume <= MAX_VOLUME) volumes.add(volume);
  }
  return volumes.size > 0 ? volumes : null;
}

// True when `next` owns a volume that `previous` did not.
export function volumesIncreased(previous, next) {
  const before = parseVolumes(previous);
  const after = parseVolumes(next);
  if (!before || !after) return false;
  for (const volume of after) {
    if (!before.has(volume)) return true;
  }
  return false;
}

// The 読了日 an importer should leave on the row after it rewrites 持っている巻.
export function finishedOnAfterImport({ previousVolumes, nextVolumes, finishedOn }) {
  const current = typeof finishedOn === "string" && finishedOn ? finishedOn : null;
  return volumesIncreased(previousVolumes, nextVolumes) ? null : current;
}
