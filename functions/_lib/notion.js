import { dateOnly } from "./finished.js";

function plainText(items) {
  if (!Array.isArray(items)) return "";
  return items.map((item) => {
    if (!item || typeof item !== "object") return "";
    if (typeof item.plain_text === "string") return item.plain_text;
    if (typeof item.text?.content === "string") return item.text.content;
    return "";
  }).join("");
}

function selectName(property) {
  const name = property?.select?.name;
  return typeof name === "string" ? name : "";
}

function multiNames(property) {
  if (!Array.isArray(property?.multi_select)) return [];
  return property.multi_select
    .map((item) => item?.name)
    .filter((name) => typeof name === "string" && name.length > 0);
}

function coverObjectUrl(cover) {
  if (!cover || typeof cover !== "object") return "";
  if (cover.type === "external" && typeof cover.external?.url === "string") {
    return cover.external.url;
  }
  if (cover.type === "file" && typeof cover.file?.url === "string") {
    return cover.file.url;
  }
  return "";
}

function firstFileUrl(property) {
  if (!Array.isArray(property?.files)) return "";
  for (const file of property.files) {
    const url = coverObjectUrl(file);
    if (url) return url;
  }
  return "";
}

// Cover order: 表紙URL, then the first file on 表紙, then the page cover.
export function coverFromPage(page) {
  const properties = page?.properties;
  const direct = properties?.["表紙URL"];
  if (typeof direct?.url === "string" && direct.url.trim()) return direct.url;
  const fromFiles = firstFileUrl(properties?.["表紙"]);
  if (fromFiles) return fromFiles;
  return coverObjectUrl(page?.cover);
}

export function mapNotionPage(page) {
  const properties = page?.properties ?? {};
  const workUrl = properties["作品URL"];
  return {
    id: typeof page?.id === "string" ? page.id : "",
    title: plainText(properties["作品名"]?.title),
    author: plainText(properties["作者"]?.rich_text),
    kind: selectName(properties["種類"]),
    genre: selectName(properties["ジャンル"]),
    accounts: multiNames(properties["アカウント"]),
    stores: multiNames(properties["ストア"]),
    status: multiNames(properties["状態"]),
    volumes: plainText(properties["持っている巻"]?.rich_text),
    cover: coverFromPage(page),
    url: typeof workUrl?.url === "string" ? workUrl.url : "",
    adult: properties["成人向け"]?.checkbox === true,
    // Notion 読了日: "YYYY-MM-DD" when read, null when unread.
    finishedOn: dateOnly(properties["読了日"]?.date?.start),
  };
}
