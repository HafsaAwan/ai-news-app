import { XMLParser } from "fast-xml-parser";
import { Parser as HtmlParser } from "htmlparser2";
import { cleanArticleUrl } from "./urls";

const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  parseTagValue: false,
  maxNestedTags: 32,
  processEntities: true,
});

const breaks = new Set(["br", "p", "div", "li", "blockquote", "h1", "h2", "h3"]);

function plainText(value: string, limit: number) {
  let text = "";
  let hidden = 0;
  const html = new HtmlParser({
    onopentag(name) {
      if (name === "script" || name === "style") hidden++;
      if (breaks.has(name)) text += " ";
    },
    onclosetag(name) {
      if (name === "script" || name === "style") hidden--;
      if (breaks.has(name)) text += " ";
    },
    ontext(chunk) {
      if (!hidden) text += chunk;
    },
  });
  html.end(value);
  const normal = text.replace(/[\u0000-\u001f\u007f\s]+/gu, " ").trim();
  return Array.from(normal).slice(0, limit).join("").trim();
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined ? [] : [value];
}

function text(value: unknown) {
  return typeof value === "string" ? value : typeof object(value)["#text"] === "string"
    ? String(object(value)["#text"])
    : "";
}

function language(value: unknown) {
  const valueText = text(value).trim();
  return /^[a-z]{2,8}(?:-[a-z0-9]{1,8}){0,4}$/i.test(valueText) ? valueText.toLowerCase() : null;
}

function date(value: unknown) {
  const raw = text(value).trim();
  if (!/^(?:\d{4}-\d{2}-\d{2}(?:T.*)?|(?:[a-z]{3},\s*)?\d{1,2}\s+[a-z]{3}\s+\d{4}\s+.+)$/i.test(raw)
    || raw.length > 80) return null;
  const time = Date.parse(raw);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function baseUrl(value: unknown, parent: URL) {
  const base = text(value);
  return base ? new URL(base, parent) : parent;
}

export function parseFeed(xml: string, url: URL) {
  // Refuse document-defined entities, including external declarations.
  if (/<!DOCTYPE\b/i.test(xml)) throw new Error("Invalid feed");
  const document = object(parser.parse(xml, true));
  const atom = document.feed !== undefined;
  const root = atom ? document.feed : document.rss ?? document.RDF;
  if (root === undefined || (!atom && document.rss !== undefined && object(root).channel === undefined)) {
    throw new Error("Invalid feed");
  }
  const feed = object(root);
  const channel = atom ? feed : object(feed.channel);
  const entries = list(atom ? feed.entry : feed.item ?? channel.item).slice(0, 100);
  const feedLanguage = language(channel.language ?? channel["@_lang"]);
  const feedBase = baseUrl(channel["@_base"], baseUrl(feed["@_base"], url));

  return entries.flatMap((value) => {
    const entry = object(value);
    const title = plainText(text(entry.title), 240);
    const description = plainText(text(atom ? entry.summary : entry.description), 320);
    if (!title) return [];

    try {
      const alternate = list(entry.link).map(object).find((link) =>
        (!link["@_rel"] || link["@_rel"] === "alternate") && typeof link["@_href"] === "string");
      const href = atom ? text(alternate?.["@_href"]) : text(entry.link);
      const base = baseUrl(alternate?.["@_base"], baseUrl(entry["@_base"], feedBase));
      const link = cleanArticleUrl(href, base);
      if (!link) return [];

      return [{
        ...link,
        title,
        description,
        publishedAt: date(entry.published ?? entry.pubDate ?? entry.date),
        language: language(entry["@_lang"] ?? entry.language) ?? feedLanguage,
      }];
    } catch {
      return [];
    }
  });
}
