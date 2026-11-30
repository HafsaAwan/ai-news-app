import { z } from "zod";
import weights from "../../../config/scoring.json";
import { cleanArticleUrl } from "../ingest/urls";

const endpoint = "https://hn.algolia.com/api/v1/search";
const hit = z.object({ url: z.string().nullable(), points: z.number().int().nonnegative().nullable() });
const payload = z.object({ hits: z.array(z.unknown()).max(10) });

export async function hackerNewsBoost(canonicalUrl: string, request: typeof fetch = fetch) {
  try {
    const article = new URL(canonicalUrl);
    const url = new URL(endpoint);
    const query = article.hostname + article.pathname;
    if (query.length > 400) return null;
    url.search = new URLSearchParams({
      query, restrictSearchableAttributes: "url", tags: "story",
      hitsPerPage: "10", attributesToRetrieve: "url,points",
    }).toString();
    const response = await request(url, { signal: AbortSignal.timeout(2000), redirect: "error" });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 64 * 1024) {
          await reader.cancel();
          return null;
        }
        parts.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const result = payload.safeParse(JSON.parse(Buffer.concat(parts).toString("utf8")));
    if (!result.success) return null;
    let points = 0;
    for (const item of result.data.hits) {
      const candidate = hit.safeParse(item);
      if (candidate.success && candidate.data.url
        && cleanArticleUrl(candidate.data.url, article)?.canonicalUrl === canonicalUrl) {
        points = Math.max(points, candidate.data.points ?? 0);
      }
    }
    return Math.min(weights.hackerNews.max, Math.floor(points / weights.hackerNews.pointsPerBoost));
  } catch {
    return null;
  }
}
