import { excludeFinished, filterByKind, hasFinished, isFinished, pickDifferent } from "./pick.js";
import { formatFinishedOn, saveFinishedOn, todayInTokyo, withFinishedOn } from "./finished.js";
import { failureKind } from "./load.js";
import { safeImageSrc, safeLink, storeLinkLabel } from "./links.js";
import { matchesQuery } from "./search.js";

const CATEGORIES = ["全部", "漫画", "技術書", "ラノベ", "その他"];
const FRIENDLY_ERROR = "本棚を読み込めませんでした。通信状況を確認して、もう一度試してください。";
const AUTH_ERROR = "ログインの有効期限が切れたようです。ページを開き直してログインしてください。";

const state = {
  status: "loading",
  books: [],
  message: "",
  authExpired: false,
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
  state.authExpired = false;
  state.detailId = null;
  builtView = "";
  render();
  try {
    // "manual" keeps an Access redirect visible instead of failing as CORS.
    const response = await fetch("/api/books", {
      headers: { Accept: "application/json" },
      redirect: "manual",
      credentials: "same-origin",
      // Revalidate, so a reload right after marking a book read never shows
      // the browser's older copy.
      cache: "no-cache",
    });
    if (failureKind(response) === "auth") {
      state.authExpired = true;
      throw new Error(AUTH_ERROR);
    }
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
    button.textContent = state.authExpired ? "ログインし直す" : "再読み込み";
    // A full page load lets Cloudflare Access run its login when the
    // session has expired; a plain refetch never reaches it.
    button.addEventListener("click", () => {
      location.reload();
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
  button.dataset.id = book.id;
  const cover = document.createElement("div");
  cover.className = "cover";
  cover.append(coverImage(book, { lazy: true, labeled: false }));
  if (book.adult) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = "成人向け";
    cover.append(badge);
  }
  if (isFinished(book)) {
    const read = document.createElement("span");
    read.className = "badge read";
    read.textContent = "読了";
    cover.append(read);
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
  if (link) card.append(storeLink(book, link));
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

function storeLink(book, href) {
  const link = document.createElement("a");
  link.className = "store-link";
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = storeLinkLabel(book, href);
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
  const id = state.detailId;
  state.detailId = null;
  renderSheet();
  // Saving 読了 redraws the shelf, which replaces the card that opened the sheet.
  let target = lastFocused;
  if (target && !target.isConnected) {
    target = [...document.querySelectorAll(".card")].find((card) => card.dataset.id === id) || null;
  }
  if (target && typeof target.focus === "function") target.focus();
  lastFocused = null;
}

// After a successful save: update the in-memory books and every view that
// depends on finishedOn, without reloading the shelf.
function applyFinishedOn(id, finishedOn) {
  state.books = withFinishedOn(state.books, id, finishedOn);
  if (state.status !== "ready") return;
  if (builtView === "shelf") {
    updateShelf();
  } else if (builtView === "next") {
    const before = state.currentId;
    ensureCurrentPick();
    state.animatePick = state.currentId !== before;
    updateNext();
  }
}

// The 読了日 row of the detail sheet. Unread: 「読了にする」 records today (Japan
// time). Read: the date can be changed, or cleared with 「読了を取り消す」.
function finishedField(book, message = "") {
  const wrap = document.createElement("div");
  wrap.className = "finished";
  const controls = document.createElement("div");
  controls.className = "finished-row";
  const note = document.createElement("p");
  note.className = "finished-note";
  note.setAttribute("role", "status");
  note.textContent = message;
  wrap.append(controls, note);
  const row = field("読了日", wrap);
  const current = isFinished(book) ? book.finishedOn : null;
  let input = null;

  async function save(value, done) {
    const inputs = [...controls.querySelectorAll("button, input")];
    for (const item of inputs) item.disabled = true;
    note.classList.remove("error");
    note.textContent = "保存中…";
    const result = await saveFinishedOn(book.id, value);
    if (!result.ok) {
      for (const item of inputs) item.disabled = false;
      if (input) input.value = current;
      note.classList.add("error");
      note.textContent = result.message;
      return;
    }
    applyFinishedOn(book.id, result.finishedOn);
    if (!row.isConnected) return;
    const updated = state.books.find((item) => item.id === book.id) || { ...book, finishedOn: result.finishedOn };
    const replacement = finishedField(updated, done);
    row.replaceWith(replacement);
    replacement.querySelector("input, button")?.focus();
  }

  if (!current) {
    const label = document.createElement("span");
    label.className = "finished-state";
    label.textContent = "未読";
    const mark = document.createElement("button");
    mark.type = "button";
    mark.className = "primary compact";
    mark.textContent = "読了にする";
    mark.addEventListener("click", () => save(todayInTokyo(), "読了にしました"));
    controls.append(label, mark);
    return row;
  }

  input = document.createElement("input");
  input.type = "date";
  input.className = "date-input";
  input.value = current;
  input.max = todayInTokyo();
  input.required = true;
  input.setAttribute("aria-label", "読了日");
  input.title = formatFinishedOn(current);
  input.addEventListener("change", () => {
    const value = input.value;
    // An emptied or unchanged field is not a save; clearing uses the button.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value === current) {
      input.value = current;
      return;
    }
    if (value > input.max) {
      input.value = current;
      note.classList.add("error");
      note.textContent = "未来の日付は選べません。";
      return;
    }
    save(value, "読了日を変更しました");
  });
  const undo = document.createElement("button");
  undo.type = "button";
  undo.className = "secondary";
  undo.textContent = "読了を取り消す";
  undo.addEventListener("click", () => save(null, "読了を取り消しました"));
  controls.append(input, undo);
  return row;
}

function removeSheet() {
  const open = sheetRoot.querySelector("dialog");
  if (open?.open) open.close();
  sheetRoot.replaceChildren();
  document.body.classList.remove("sheet-open");
}

// A modal <dialog> keeps Tab inside the sheet, makes the page behind it
// inert, and turns Escape into a cancel event.
function renderSheet() {
  const book = state.status === "ready" ? state.books.find((item) => item.id === state.detailId) : null;
  removeSheet();
  if (!book) return;

  const sheet = document.createElement("dialog");
  sheet.className = "sheet";
  sheet.setAttribute("aria-labelledby", "sheet-title");
  sheet.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeDetail();
  });
  // Clicks on the ::backdrop target the dialog itself; content sits inside .sheet-body.
  sheet.addEventListener("click", (event) => {
    if (event.target === sheet) closeDetail();
  });

  const body = document.createElement("div");
  body.className = "sheet-body";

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
  body.append(
    bar,
    cover,
    title,
    author,
    field("種類", plainValue(text(book.kind))),
    field("ジャンル", plainValue(text(book.genre))),
    field("アカウント", accounts.length ? chipRow(accounts) : plainValue("—")),
    field("状態", statuses.length ? chipRow(statuses) : plainValue("—")),
    field("持っている巻", plainValue(text(book.volumes))),
    finishedField(book),
  );
  if (book.adult) {
    const adult = document.createElement("p");
    adult.className = "adult";
    adult.textContent = "成人向け";
    body.append(adult);
  }
  const link = safeLink(book.url);
  if (link) body.append(storeLink(book, link));

  sheet.append(body);
  sheetRoot.replaceChildren(sheet);
  document.body.classList.add("sheet-open");
  sheet.showModal();
  close.focus();
}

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
