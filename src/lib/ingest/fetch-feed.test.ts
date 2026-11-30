import { expect, test, vi } from "vitest";
import type { IncomingHttpHeaders } from "node:http";
import { gzipSync } from "node:zlib";
import { createFeedFetcher } from "./fetch-feed";
import { parseFeed } from "./parse-feed";

const host = "https://example.com/feed";
const contact = "Fixture feed reader (contact: reader@example.com)";
const address = { address: "1.1.1.1", family: 4 };
const resolve = async () => [address];
const xml = "<rss><channel/></rss>";

function response(status: number, headers: IncomingHttpHeaders = {}, chunks: (string | Buffer)[] = []) {
  return {
    status,
    headers,
    close: vi.fn(),
    body: (async function* () {
      for (const chunk of chunks) yield typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    })(),
  };
}

test("pins an approved address and sends conditional headers for the original feed", async () => {
  const notModified = response(304, { etag: '"new"' });
  const request = vi.fn(async () => notModified);
  const fetch = createFeedFetcher({ resolve, request });

  await expect(fetch(host, contact, { etag: '"old"', lastModified: "Fri, 20 Nov 2026 10:00:00 GMT" }))
    .resolves.toMatchObject({ xml: null, etag: '"new"' });
  expect(request).toHaveBeenCalledWith(new URL(host), address, expect.objectContaining({
    "User-Agent": contact, "If-None-Match": '"old"', "If-Modified-Since": "Fri, 20 Nov 2026 10:00:00 GMT",
  }), expect.any(AbortSignal));
  expect(notModified.close).toHaveBeenCalledOnce();
});

test("validates DNS on redirects, does not forward validators and closes each response", async () => {
  const first = response(302, { location: "https://example.org/rss" });
  const final = response(200, { "content-type": "application/rss+xml", etag: '"other"' }, [xml]);
  const request = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(final);
  const dns = vi.fn(resolve);
  const fetch = createFeedFetcher({ resolve: dns, request });

  await expect(fetch(host, contact, { etag: '"old"', lastModified: null }))
    .resolves.toMatchObject({ xml, etag: null });
  expect(dns.mock.calls).toEqual([["example.com"], ["example.org"]]);
  expect(request.mock.calls[1][2]).not.toHaveProperty("If-None-Match");
  expect(first.close).toHaveBeenCalledOnce();
  expect(final.close).toHaveBeenCalledOnce();
});

test("blocks any nonpublic DNS answer before opening a connection", async () => {
  const request = vi.fn();
  const fetch = createFeedFetcher({ request, resolve: async () => [address, { address: "::1", family: 6 }] });
  await expect(fetch(host, contact)).rejects.toThrow("unsafe_address");
  expect(request).not.toHaveBeenCalled();
});

test("blocks a redirect whose resolved target is unsafe", async () => {
  const request = vi.fn(async () => response(302, { location: "https://example.org/rss" }));
  const fetch = createFeedFetcher({ request, resolve: async (hostname) =>
    hostname === "example.com" ? [address] : [{ address: "192.168.1.2", family: 4 }],
  });
  await expect(fetch(host, contact)).rejects.toThrow("unsafe_address");
  expect(request).toHaveBeenCalledOnce();
});

test("allows at most three redirects", async () => {
  let index = 0;
  const request = vi.fn(async () => response(301, { location: "https://redirect" + ++index + ".example.org/rss" }));
  const fetch = createFeedFetcher({ request, resolve });
  await expect(fetch(host, contact)).rejects.toThrow("redirect_limit_or_missing");
  expect(request).toHaveBeenCalledTimes(4);
});

test("caps streamed bytes and rejects nonfeed responses and errors", async () => {
  const overflow = response(200, { "content-type": "application/xml" }, ["12345", "67890"]);
  const request = vi.fn().mockResolvedValueOnce(overflow)
    .mockResolvedValueOnce(response(200, { "content-type": "text/html" }))
    .mockResolvedValueOnce(response(503));
  const fetch = createFeedFetcher({ request, resolve, maxBytes: 8 });
  await expect(fetch(host, contact)).rejects.toThrow("feed_too_large");
  expect(overflow.close).toHaveBeenCalledOnce();
  await expect(fetch("https://example.org/feed", contact)).rejects.toThrow("unsupported_feed_format");
  await expect(fetch("https://example.net/feed", contact)).rejects.toThrow("http_503");
});

test("accepts a gzip-compressed XML feed at the configured DeepMind URL", async () => {
  const url = "https://deepmind.google/blog/rss.xml";
  const compressed = response(200, {
    "content-type": "application/xml; charset=utf-8",
    "content-encoding": "gzip",
  }, [gzipSync(xml)]);
  const fetch = createFeedFetcher({ resolve, request: async () => compressed });
  const result = await fetch(url, contact);
  expect(result).toMatchObject({ xml, encoding: "gzip" });
  expect(parseFeed(result.xml ?? "", result.url)).toEqual([]);
  expect(compressed.close).toHaveBeenCalledOnce();
});

test("caps compressed and expanded bytes and rejects unknown compression", async () => {
  const headers = { "content-type": "application/xml", "content-encoding": "gzip" };
  const compressed = gzipSync("x".repeat(1024));
  const request = vi.fn()
    .mockResolvedValueOnce(response(200, headers, [compressed]))
    .mockResolvedValueOnce(response(200, headers, [Buffer.alloc(256)]))
    .mockResolvedValueOnce(response(200, { ...headers, "content-encoding": "unknown" }));
  const fetch = createFeedFetcher({ resolve, request, maxBytes: 128 });
  await expect(fetch(host, contact)).rejects.toThrow("feed_too_large");
  await expect(fetch("https://example.org/feed", contact)).rejects.toThrow("feed_too_large");
  await expect(fetch("https://example.net/feed", contact)).rejects.toThrow("unsupported_content_encoding");
});

test("times out DNS and spaces requests to the same host", async () => {
  const timeout = createFeedFetcher({ resolve: () => new Promise(() => {}), timeoutMs: 15 });
  await expect(timeout(host, contact)).rejects.toThrow("timeout");

  const startTimes: number[] = [];
  const fetch = createFeedFetcher({ resolve, request: async () => {
    startTimes.push(performance.now());
    return response(200, { "content-type": "application/xml" }, [xml]);
  } });
  await Promise.all([fetch(host, contact), fetch(host, contact)]);
  expect(startTimes[1] - startTimes[0]).toBeGreaterThanOrEqual(1000);
});
