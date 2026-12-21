// 持っている巻 is free text. This turns it into the set of owned volume
// numbers, or null when the text cannot be read as volumes at all.
//
// Forms seen in the shelf, plus the hyphen ranges the importers also write:
//   "1〜15巻" / "1-12" / "１～３巻"  → inclusive integer range
//   "全5巻" / "全5冊"                → 1..5
//   "20巻" / "18巻" / "1巻"          → that one volume, not a count of 20
//   "1、2、2.5、3巻" / "1-2, 5巻"     → those volumes (2.5 stays one volume)
//   "" / "上巻" / "第2版"            → null (unknown, not zero)
// Edition, year, month, day and printing numbers are not volumes.

const RANGE = /(\d+)\s*[〜~\-‐–—ー]\s*(\d+)/g;
const ALL = /全\s*(\d+)\s*(?:巻|冊)/g;
const NOT_VOLUME = /\d+\s*(?:版|年|月|日|刷)/g;
const DECIMAL = /\d+\.\d+/g;
const MAX_VOLUME = 9999;
const MAX_RANGE = 2000;

function addRange(set, low, high) {
  if (!Number.isInteger(low) || !Number.isInteger(high)) return;
  if (low < 0 || high > MAX_VOLUME || high < low || high - low > MAX_RANGE) return;
  for (let volume = low; volume <= high; volume += 1) set.add(volume);
}

function addNumber(set, value) {
  if (!Number.isFinite(value) || value < 0 || value > MAX_VOLUME) return;
  set.add(value);
}

// "1〜3巻、5巻" → Set {1, 2, 3, 5}; "全5巻" → Set {1..5}; "20巻" → Set {20}.
// Returns null when the text holds no volume numbers (blank, "上巻", "第2版").
export function parseVolumes(text) {
  if (typeof text !== "string") return null;
  let rest = text.normalize("NFKC").replace(NOT_VOLUME, " ");
  const volumes = new Set();
  const decimals = [];
  // Lift 2.5 out before the integer scan, so it does not become volumes 2 and 5.
  rest = rest.replace(DECIMAL, (token) => {
    decimals.push(Number(token));
    return " ";
  });
  rest = rest.replace(ALL, (_, count) => {
    addRange(volumes, 1, Number(count));
    return " ";
  });
  rest = rest.replace(RANGE, (_, low, high) => {
    addRange(volumes, Number(low), Number(high));
    return " ";
  });
  for (const match of rest.matchAll(/\d+/g)) addNumber(volumes, Number(match[0]));
  for (const value of decimals) addNumber(volumes, value);
  return volumes.size > 0 ? volumes : null;
}

// How many distinct volumes the text lists. null when it cannot be read.
export function volumeCount(text) {
  const volumes = parseVolumes(text);
  return volumes ? volumes.size : null;
}
