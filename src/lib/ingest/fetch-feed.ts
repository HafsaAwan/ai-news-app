import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { hostname, isPublicAddress, publicHttpUrl } from "./urls";

export const MAX_FEED_BYTES = 2 * 1024 * 1024;
const redirects = new Set([301, 302, 303, 307, 308]);
const xmlTypes = new Set(["application/rss+xml", "application/atom+xml", "application/rdf+xml",
  "application/xml", "text/xml"]);
type Address = { address: string; family: number };
type FeedHeaders = Record<string, string>;
type Validators = { etag: string | null; lastModified: string | null };
type Response = {
  status: number;
  headers: IncomingHttpHeaders;
  body: AsyncIterable<Uint8Array>;
  close: () => void;
};
type Transport = (url: URL, target: Address, headers: FeedHeaders, signal: AbortSignal) => Promise<Response>;

export class FeedError extends Error {}

const requestPinned: Transport = (url, target, headers, signal) => new Promise((resolve, reject) => {
  const options: import("node:https").RequestOptions = {
    agent: false,
    family: target.family,
    // Keep the URL hostname for Host and TLS verification. Connect only to the checked address.
    lookup: (_host, lookupOptions, callback) => {
      if (lookupOptions.all) callback(null, [target]);
      else callback(null, target.address, target.family);
    },
    rejectUnauthorized: true,
    maxHeaderSize: 16 * 1024,
    headers,
    signal,
  };
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  const req = request(url, options, (response) => resolve({
    status: response.statusCode ?? 0,
    headers: response.headers,
    body: response,
    close: () => response.destroy(),
  }));
  req.once("error", reject);
  req.end();
});

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function safeValidator(value: string | undefined, limit: number) {
  return value && value.length <= limit && /^[\x20-\x7e]+$/.test(value) ? value : null;
}

async function* boundedBody(body: AsyncIterable<Uint8Array>, maxBytes: number, signal: AbortSignal) {
  let size = 0;
  for await (const chunk of body) {
    signal.throwIfAborted();
    size += chunk.byteLength;
    if (size > maxBytes) throw new FeedError("feed_too_large");
    yield chunk;
  }
}

async function readBody(response: Response, maxBytes: number, signal: AbortSignal) {
  const encoding = response.headers["content-encoding"]?.trim().toLowerCase() ?? "identity";
  const decoder = encoding === "gzip" ? createGunzip()
    : encoding === "br" ? createBrotliDecompress()
      : encoding === "deflate" ? createInflate() : null;
  if (!decoder && encoding !== "identity") throw new FeedError("unsupported_content_encoding");
  const chunks: Uint8Array[] = [];
  const collect = async (body: AsyncIterable<Uint8Array>) => {
    for await (const chunk of boundedBody(body, maxBytes, signal)) chunks.push(chunk);
  };
  const wire = boundedBody(response.body, maxBytes, signal);
  if (decoder) {
    try {
      await pipeline(wire, decoder, collect, { signal });
    } catch (error) {
      if (error instanceof FeedError || signal.aborted) throw error;
      throw new FeedError("invalid_content_encoding");
    }
  } else {
    await collect(wire);
  }
  const xml = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  return { xml, encoding };
}

export function createFeedFetcher({
  resolve = (host: string) => lookup(host, { all: true }),
  request = requestPinned,
  maxBytes = MAX_FEED_BYTES,
  timeoutMs = 15_000,
}: {
  resolve?: (host: string) => Promise<Address[]>;
  request?: Transport;
  maxBytes?: number;
  timeoutMs?: number;
} = {}) {
  const nextRequestAt = new Map<string, number>();

  async function waitForHost(host: string, signal: AbortSignal) {
    let remaining = (nextRequestAt.get(host) ?? 0) - performance.now();
    while (remaining > 0) {
      await delay(Math.ceil(remaining), undefined, { signal });
      remaining = (nextRequestAt.get(host) ?? 0) - performance.now();
    }
    signal.throwIfAborted();
    nextRequestAt.set(host, performance.now() + 1000);
  }

  return async (input: string, userAgent: string, validators?: Validators) => {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      let url = publicHttpUrl(input);
      for (let hop = 0; hop <= 3; hop++) {
        const host = hostname(url);
        const family = isIP(host);
        const answers = family ? [{ address: host, family }] : await abortable(resolve(host), signal);
        const target = answers.find((answer) => answer.family === 4) ?? answers.at(0);
        if (!target || answers.some(({ address, family }) => isIP(address) !== family || !isPublicAddress(address))) {
          throw new FeedError("unsafe_address");
        }

        const headers: FeedHeaders = {
          "User-Agent": userAgent,
          Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, application/rdf+xml",
          "Accept-Encoding": "gzip, br, deflate",
        };
        if (hop === 0 && validators) {
          const etag = safeValidator(validators.etag ?? undefined, 1024);
          const modified = safeValidator(validators.lastModified ?? undefined, 128);
          if (etag) headers["If-None-Match"] = etag;
          if (modified) headers["If-Modified-Since"] = modified;
        }

        await waitForHost(host, signal);
        const response = await request(url, target, headers, signal);
        try {
          if (redirects.has(response.status)) {
            if (hop === 3 || !response.headers.location) throw new FeedError("redirect_limit_or_missing");
            const next = publicHttpUrl(response.headers.location, url);
            if (url.protocol === "https:" && next.protocol === "http:") throw new FeedError("unsafe_redirect");
            url = next;
            continue;
          }
          const etag = hop === 0 ? safeValidator(response.headers.etag, 1024) : null;
          const lastModified = hop === 0 ? safeValidator(response.headers["last-modified"], 128) : null;
          if (response.status === 304 && (headers["If-None-Match"] || headers["If-Modified-Since"])) {
            return { xml: null, encoding: null, url, etag, lastModified };
          }
          if (response.status !== 200) throw new FeedError("http_" + response.status);
          const type = response.headers["content-type"]?.split(";")[0].trim().toLowerCase();
          if (!type || !xmlTypes.has(type)) throw new FeedError("unsupported_feed_format");
          if (Number(response.headers["content-length"]) > maxBytes) throw new FeedError("feed_too_large");

          return { ...await readBody(response, maxBytes, signal), url, etag, lastModified };
        } finally {
          response.close();
        }
      }
      throw new FeedError("redirect_limit_or_missing");
    } catch (error) {
      if (signal.aborted) throw new FeedError("timeout");
      if (error instanceof FeedError) throw error;
      throw new FeedError("request_failed");
    }
  };
}
