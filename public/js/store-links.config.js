// Stores the link label can name ("<label>で開く"). Checked top to bottom.
// hostPattern is tested against the lowercased link host, which decides
// first. namePattern is tested against each entry of the book's stores list,
// used only when the host matches nothing. Leave off the g flag (the same
// regex is reused). To add a store, add a row here.
export const STORE_LINKS = [
  { label: "DMM", hostPattern: /(^|\.)dmm\.(com|co\.jp)$/, namePattern: /dmm|fanza/i },
  { label: "Kindle", hostPattern: /(^|\.)amazon\.[a-z.]+$/, namePattern: /kindle|amazon/i },
];
