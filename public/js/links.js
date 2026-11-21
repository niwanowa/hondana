const PLACEHOLDER = "/placeholder.svg";

// Covers load cross-origin, so only https (or a same-origin path) is allowed.
export function safeImageSrc(value) {
  if (typeof value !== "string" || value.length === 0) return PLACEHOLDER;
  if (value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")) return value;
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return url.href;
  } catch {
    return PLACEHOLDER;
  }
  return PLACEHOLDER;
}

export function safeLink(value) {
  if (typeof value !== "string" || value.length === 0) return "";
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch {
    return "";
  }
  return "";
}

function storeOfHost(host) {
  if (/(^|\.)dmm\.(com|co\.jp)$/.test(host)) return "DMM";
  if (/(^|\.)amazon\.[a-z.]+$/.test(host)) return "Kindle";
  return "";
}

function storeOfName(name) {
  if (/dmm|fanza/i.test(name)) return "DMM";
  if (/kindle|amazon/i.test(name)) return "Kindle";
  return "";
}

// The link opens one URL, so its host decides first. Otherwise the stores
// list decides when it names exactly one known store.
export function storeLinkLabel(book, href) {
  let host = "";
  try {
    host = new URL(href).hostname.toLowerCase();
  } catch {
    host = "";
  }
  const fromHost = storeOfHost(host);
  if (fromHost) return `${fromHost}で開く`;
  const stores = Array.isArray(book?.stores) ? book.stores.filter((item) => typeof item === "string") : [];
  const known = new Set(stores.map(storeOfName).filter(Boolean));
  if (known.size === 1) return `${[...known][0]}で開く`;
  return "ストアで開く";
}
