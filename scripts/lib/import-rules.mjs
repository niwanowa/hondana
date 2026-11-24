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
// worse than leaving one in place). The reader lives in one place so the shelf
// display counts volumes the same way.

import { parseVolumes } from "../../functions/_lib/volumes.js";

export { parseVolumes };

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
