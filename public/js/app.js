import { excludeFinished, filterByKind, hasFinished, pickDifferent } from "./pick.js";
import { matchesQuery } from "./search.js";

const CATEGORIES = ["全部", "漫画", "技術書", "ラノベ", "その他"];
const FRIENDLY_ERROR = "本棚を読み込めませんでした。通信状況を確認して、もう一度試してください。";

const state = {
  status: "loading",
  books: [],
  message: "",
  generatedAt: "",
  category: "全部",
  query: "",
  nextKind: "全部",
  excludeFinished: false,
  currentId: null,
  detailId: null,
  animatePick: false,
};

const main = document.querySelector("#main");
const sheetRoot = document.querySelector("#sheet-root");
const viewTitle = document.querySelector("#view-title");
const viewKicker = document.querySelector("#view-kicker");
let builtView = "";
let lastFocused = null;

function route() {
  return (location.hash || "#/").startsWith("#/next") ? "next" : "shelf";
}

function formatWhen(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ja-JP", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function safeImageSrc(value) {
  if (typeof value !== "string" || value.length === 0) return "/placeholder.svg";
  if (value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")) return value;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch {
    return "/placeholder.svg";
  }
  return "/placeholder.svg";
}

function safeLink(value) {
  if (typeof value !== "string" || value.length === 0) return "";
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch {
    return "";
  }
  return "";
}

function text(value, fallback = "—") {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || fallback;
}

function listOf(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item.length > 0) : [];
}

function searchedBooks() {
  return state.books.filter((book) => matchesQuery(book, state.query));
}

function categoryCounts() {
  const searched = searchedBooks();
  const tally = { 全部: searched.length };
  for (const kind of CATEGORIES.slice(1)) {
    tally[kind] = searched.filter((book) => book.kind === kind).length;
  }
  return tally;
}

function shelfBooks() {
  return searchedBooks().filter((book) => state.category === "全部" || book.kind === state.category);
}

function nextPool() {
  const hideFinished = state.excludeFinished && hasFinished(state.books);
  return excludeFinished(filterByKind(state.books, state.nextKind), hideFinished);
}

function ensureCurrentPick() {
  const pool = nextPool();
  if (pool.some((book) => book.id === state.currentId)) return;
  const picked = pickDifferent(pool, null);
  state.currentId = picked ? picked.id : null;
}

async function loadBooks() {
  state.status = "loading";
  state.message = "";
  state.detailId = null;
  builtView = "";
  render();
  try {
    const response = await fetch("/api/books", { headers: { Accept: "application/json" } });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload || !Array.isArray(payload.books)) {
      const message = payload && typeof payload.error === "string" ? payload.error : FRIENDLY_ERROR;
      throw new Error(message);
    }
    state.books = payload.books;
    state.generatedAt = typeof payload.generatedAt === "string" ? payload.generatedAt : "";
    state.status = "ready";
    ensureCurrentPick();
  } catch (error) {
    state.status = "error";
    const raw = error instanceof Error ? error.message : "";
    state.message = raw && !/fetch|network|load failed/i.test(raw) ? raw : FRIENDLY_ERROR;
  }
  builtView = "";
  render();
}

function updateChrome() {
  const next = route() === "next";
  viewTitle.textContent = next ? "次なに読む？" : "本棚";
  viewKicker.textContent = next ? "一冊だけ選ぶ" : "自分の本";
  document.title = next ? "次なに読む？ · 本棚" : "本棚";
  for (const link of document.querySelectorAll(".tabbar a")) {
    const active = link.dataset.route === (next ? "next" : "shelf");
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

function render() {
  updateChrome();
  if (state.status !== "ready") {
    renderStatus();
    renderSheet();
    return;
  }
  const view = route();
  if (builtView !== view) {
    builtView = view;
    if (view === "shelf") buildShelf();
    else buildNext();
  }
  if (view === "shelf") updateShelf();
  else updateNext();
  renderSheet();
}

function renderStatus() {
  main.classList.remove("next-screen");
  main.replaceChildren();
  const box = document.createElement("section");
  box.className = "status";
  const title = document.createElement("h2");
  const body = document.createElement("p");
  if (state.status === "loading") {
    title.textContent = "読み込み中…";
    body.textContent = "本棚を開いています。";
    box.append(title, body);
  } else {
    title.textContent = "読み込めませんでした";
    body.textContent = state.message || FRIENDLY_ERROR;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "primary";
    button.textContent = "再読み込み";
    button.addEventListener("click", () => {
      loadBooks();
    });
    box.append(title, body, button);
  }
  main.append(box);
}

function buildShelf() {
  main.classList.remove("next-screen");
  main.replaceChildren();
  const search = document.createElement("input");
  search.className = "search";
  search.type = "search";
  search.placeholder = "タイトル・作者で検索";
  search.autocomplete = "off";
  search.enterKeyHint = "search";
  search.setAttribute("aria-label", "タイトル・作者で検索");
  search.value = state.query;
  search.addEventListener("input", () => {
    state.query = search.value;
    updateShelf();
  });

  const when = document.createElement("p");
  when.className = "when";
  when.id = "when";

  const cats = document.createElement("div");
  cats.className = "cats";
  cats.id = "cats";
  cats.setAttribute("role", "toolbar");
  cats.setAttribute("aria-label", "種類");

  const grid = document.createElement("div");
  grid.className = "grid";
  grid.id = "grid";

  const empty = document.createElement("p");
  empty.className = "empty";
  empty.id = "empty";
  empty.hidden = true;

  main.append(search, when, cats, grid, empty);
}

function updateShelf() {
  const when = document.querySelector("#when");
  const formatted = formatWhen(state.generatedAt);
  when.textContent = formatted ? `最終更新 ${formatted}` : "";
  when.hidden = !formatted;

  const tally = categoryCounts();
  const cats = document.querySelector("#cats");
  cats.replaceChildren();
  for (const category of CATEGORIES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chip-btn";
    button.setAttribute("aria-pressed", String(state.category === category));
    const label = document.createElement("span");
    label.textContent = category;
    const count = document.createElement("span");
    count.className = "count";
    count.textContent = String(tally[category] ?? 0);
    button.append(label, count);
    button.addEventListener("click", () => {
      state.category = category;
      updateShelf();
    });
    cats.append(button);
  }

  const books = shelfBooks();
  const grid = document.querySelector("#grid");
  const empty = document.querySelector("#empty");
  grid.replaceChildren();
  if (books.length === 0) {
    empty.hidden = false;
    empty.textContent = state.query.trim() ? "一致する本がありません。" : "この種類の本はまだありません。";
    return;
  }
  empty.hidden = true;
  for (const book of books) grid.append(renderCard(book));
}

function coverImage(book, { lazy, labeled }) {
  const img = document.createElement("img");
  img.src = safeImageSrc(book.cover);
  img.alt = labeled ? `${text(book.title, "無題")}の表紙` : "";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  if (lazy) img.loading = "lazy";
  img.addEventListener("error", () => {
    if (!img.src.endsWith("/placeholder.svg")) img.src = "/placeholder.svg";
  });
  return img;
}

function renderCard(book) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "card";
  const cover = document.createElement("div");
  cover.className = "cover";
  cover.append(coverImage(book, { lazy: true, labeled: false }));
  if (book.adult) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = "成人向け";
    cover.append(badge);
  }
  const title = document.createElement("p");
  title.className = "card-title";
  title.textContent = text(book.title, "無題");
  button.append(cover, title);
  button.addEventListener("click", () => openDetail(book.id));
  return button;
}

function buildNext() {
  main.classList.add("next-screen");
  main.replaceChildren();
  const chips = document.createElement("div");
  chips.className = "cats";
  chips.id = "next-kinds";
  chips.setAttribute("role", "toolbar");
  chips.setAttribute("aria-label", "種類");

  const checkLabel = document.createElement("label");
  checkLabel.className = "check";
  checkLabel.id = "finished-label";
  checkLabel.hidden = !hasFinished(state.books);
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.id = "exclude-finished";
  checkbox.checked = state.excludeFinished;
  checkbox.addEventListener("change", () => {
    state.excludeFinished = checkbox.checked;
    const before = state.currentId;
    ensureCurrentPick();
    state.animatePick = state.currentId !== before;
    updateNext();
  });
  const checkText = document.createElement("span");
  checkText.textContent = "読了を除く";
  checkLabel.append(checkbox, checkText);

  const stage = document.createElement("div");
  stage.id = "pick-stage";
  stage.setAttribute("aria-live", "polite");

  const again = document.createElement("button");
  again.type = "button";
  again.className = "primary again";
  again.id = "again";
  again.textContent = "もう1回";
  again.addEventListener("click", () => {
    const pool = nextPool();
    const picked = pickDifferent(pool, state.currentId);
    state.currentId = picked ? picked.id : null;
    state.animatePick = true;
    updateNext();
  });

  main.append(chips, checkLabel, stage, again);
}

function updateNext() {
  const kinds = document.querySelector("#next-kinds");
  kinds.replaceChildren();
  for (const kind of CATEGORIES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chip-btn";
    button.setAttribute("aria-pressed", String(state.nextKind === kind));
    button.textContent = kind;
    button.addEventListener("click", () => {
      if (state.nextKind === kind) return;
      state.nextKind = kind;
      const stillThere = nextPool().some((book) => book.id === state.currentId);
      if (!stillThere) {
        ensureCurrentPick();
        state.animatePick = true;
      }
      updateNext();
    });
    kinds.append(button);
  }

  const showFinished = hasFinished(state.books);
  const finishedLabel = document.querySelector("#finished-label");
  finishedLabel.hidden = !showFinished;
  document.querySelector("#exclude-finished").checked = showFinished && state.excludeFinished;

  const stage = document.querySelector("#pick-stage");
  const again = document.querySelector("#again");
  const pool = nextPool();
  const book = pool.find((item) => item.id === state.currentId) || null;
  stage.replaceChildren();
  if (!book) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "この条件の本はありません。";
    stage.append(empty);
    again.disabled = true;
    state.animatePick = false;
    return;
  }
  again.disabled = false;
  stage.append(renderPick(book, state.animatePick));
  state.animatePick = false;
}

function renderPick(book, animate) {
  const card = document.createElement("article");
  card.className = animate ? "pick-card enter" : "pick-card";
  const cover = document.createElement("div");
  cover.className = "cover hero";
  cover.append(coverImage(book, { lazy: false, labeled: true }));
  const title = document.createElement("h2");
  title.textContent = text(book.title, "無題");
  const author = document.createElement("p");
  author.className = "author";
  author.textContent = text(book.author, "作者未設定");
  const meta = document.createElement("p");
  meta.className = "meta";
  meta.textContent = text(book.kind, "種類未設定");
  card.append(cover, title, author, meta);
  const accounts = listOf(book.accounts);
  if (accounts.length) card.append(chipRow(accounts));
  const link = safeLink(book.url);
  if (link) card.append(dmmLink(link));
  return card;
}

function chipRow(items) {
  const row = document.createElement("div");
  row.className = "chips";
  for (const item of items) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = item;
    row.append(chip);
  }
  return row;
}

function dmmLink(href) {
  const link = document.createElement("a");
  link.className = "dmm";
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "DMMで開く";
  return link;
}

function plainValue(value) {
  const span = document.createElement("span");
  span.textContent = value;
  return span;
}

function field(label, node) {
  const row = document.createElement("div");
  row.className = "field";
  const dt = document.createElement("div");
  dt.className = "field-label";
  dt.textContent = label;
  const dd = document.createElement("div");
  dd.className = "field-value";
  dd.append(node);
  row.append(dt, dd);
  return row;
}

function openDetail(id) {
  lastFocused = document.activeElement;
  state.detailId = id;
  renderSheet();
}

function closeDetail() {
  if (!state.detailId) return;
  state.detailId = null;
  renderSheet();
  if (lastFocused && typeof lastFocused.focus === "function") lastFocused.focus();
  lastFocused = null;
}

function renderSheet() {
  const book = state.status === "ready" ? state.books.find((item) => item.id === state.detailId) : null;
  if (!book) {
    sheetRoot.replaceChildren();
    document.body.classList.remove("sheet-open");
    return;
  }

  const backdrop = document.createElement("div");
  backdrop.className = "backdrop";
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) closeDetail();
  });

  const sheet = document.createElement("section");
  sheet.className = "sheet";
  sheet.tabIndex = -1;
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-labelledby", "sheet-title");

  const bar = document.createElement("div");
  bar.className = "sheet-bar";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "close";
  close.textContent = "閉じる";
  close.addEventListener("click", closeDetail);
  bar.append(close);

  const cover = document.createElement("div");
  cover.className = "cover hero";
  cover.append(coverImage(book, { lazy: false, labeled: true }));

  const title = document.createElement("h2");
  title.id = "sheet-title";
  title.textContent = text(book.title, "無題");
  const author = document.createElement("p");
  author.className = "author";
  author.textContent = text(book.author, "作者未設定");

  const accounts = listOf(book.accounts);
  const statuses = listOf(book.status);
  sheet.append(
    bar,
    cover,
    title,
    author,
    field("種類", plainValue(text(book.kind))),
    field("ジャンル", plainValue(text(book.genre))),
    field("アカウント", accounts.length ? chipRow(accounts) : plainValue("—")),
    field("状態", statuses.length ? chipRow(statuses) : plainValue("—")),
    field("持っている巻", plainValue(text(book.volumes))),
  );
  if (book.adult) {
    const adult = document.createElement("p");
    adult.className = "adult";
    adult.textContent = "成人向け";
    sheet.append(adult);
  }
  const link = safeLink(book.url);
  if (link) sheet.append(dmmLink(link));

  backdrop.append(sheet);
  sheetRoot.replaceChildren(backdrop);
  document.body.classList.add("sheet-open");
  close.focus();
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.detailId) {
    event.preventDefault();
    closeDetail();
  }
});

window.addEventListener("hashchange", () => {
  state.detailId = null;
  if (state.status === "ready") ensureCurrentPick();
  builtView = "";
  render();
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

loadBooks();
