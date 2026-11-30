import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parseFeed } from "./parse-feed";

const published = new URL("https://example.com/feeds/news.xml");

test("reads bounded RSS metadata, handles missing dates and skips unsafe item links", () => {
  const xml = readFileSync(new URL("./fixtures/news-rss.xml", import.meta.url), "utf8");
  const items = parseFeed(xml, published);

  expect(items).toHaveLength(2);
  expect(items[0]).toEqual({
    title: "AI & the news",
    description: "A short summary.",
    url: "https://example.com/story?id=007",
    canonicalUrl: "https://example.com/story?id=007",
    publishedAt: "2026-11-20T10:00:00.000Z",
    language: "en-gb",
  });
  expect(items[1]).toMatchObject({ publishedAt: null, description: "" });
});

test("resolves Atom alternate links and uses only summary metadata", () => {
  const xml = readFileSync(new URL("./fixtures/news-atom.xml", import.meta.url), "utf8");
  expect(parseFeed(xml, published)).toEqual([{
    title: "AI coding & tools",
    description: "A short Atom summary.",
    url: "https://example.org/news/story?edition=uk",
    canonicalUrl: "https://example.org/news/story?edition=uk",
    publishedAt: "2026-11-20T12:00:00.000Z",
    language: "en",
  }]);
});

test("rejects malformed XML, unrelated documents, and document entity declarations", () => {
  expect(() => parseFeed("<rss><channel></rss>", published)).toThrow();
  expect(() => parseFeed("<page/>", published)).toThrow();
  expect(() => parseFeed("<!DOCTYPE rss [<!ENTITY word 'test'>]><rss><channel/></rss>", published)).toThrow();
  expect(parseFeed("<rss><channel><title>Empty</title></channel></rss>", published)).toEqual([]);
});

test("limits titles, descriptions and the number of inspected entries", () => {
  const entry = "<item><title>" + "A".repeat(300) + "</title><link>https://example.com/story</link>"
    + "<description>" + "B".repeat(500) + "</description></item>";
  const items = parseFeed("<rss><channel>" + entry.repeat(110) + "</channel></rss>", published);
  expect(items).toHaveLength(100);
  expect(items[0].title).toHaveLength(240);
  expect(items[0].description).toHaveLength(320);
});
