import { z } from "zod";
import { site } from "../../config/site";
import { londonDate } from "../digest/rank";
import { publicHttpUrl } from "../ingest/urls";
import {
  date, detailRow, digestRow, healthRow, id, recapRow, slug, sourceRow, storyColumns, storyRow,
  tier, timestamp, topic, type SourceRow, type StoryRow,
} from "./contracts";
import { readRows } from "./database";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};
const publicCache = "public, max-age=0, s-maxage=60, must-revalidate";
const count = (max: number, fallback: number) =>
  z.string().regex(/^[1-9][0-9]*$/).transform(Number).pipe(z.number().int().max(max)).optional().transform((n) => n ?? fallback);

class Problem extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

function query<T>(request: Request, schema: z.ZodType<T>) {
  const params = new URL(request.url).searchParams;
  const keys = [...params.keys()];
  if (keys.length !== new Set(keys).size) throw new Problem(400, "invalid_query");
  const result = schema.safeParse(Object.fromEntries(params));
  if (!result.success) throw new Problem(400, "invalid_query");
  return result.data;
}

const noQuery = z.strictObject({});
const digestQuery = z.strictObject({ date: date.optional(), size: count(30, 10) });
const listQuery = z.strictObject({
  topic: topic.optional(), tier: tier.optional(), source: slug.optional(),
  q: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Cf}]+$/u).optional(),
  limit: count(30, 20), cursor: z.string().min(1).max(1024).regex(/^[A-Za-z0-9_-]+$/).optional(),
});
const recapQuery = z.strictObject({ week: date.optional() });
const cursorShape = z.strictObject({ at: timestamp, id, scope: z.string() });
type Cursor = z.infer<typeof cursorShape>;

function decodeCursor(token: string, scope: string) {
  try {
    const bytes = Buffer.from(token, "base64url");
    if (bytes.toString("base64url") !== token) throw new Error();
    const cursor = cursorShape.parse(JSON.parse(bytes.toString("utf8")));
    if (cursor.scope !== scope) throw new Error();
    return cursor;
  } catch {
    throw new Problem(400, "invalid_cursor");
  }
}

function siteOrigin(request: Request) {
  const configured = new URL(site.url ?? request.url);
  if (!["http:", "https:"].includes(configured.protocol) || configured.username || configured.password) throw new Error();
  return configured.origin;
}

function cleanLink(raw: string) {
  try {
    return publicHttpUrl(raw).href;
  } catch {
    return null;
  }
}

function sourceView(source: SourceRow) {
  const homepage_url = cleanLink(source.homepage_url);
  return homepage_url ? {
    slug: source.slug, name: source.name, homepage_url, tier: source.tier, enabled: source.enabled,
  } : null;
}

function released(row: StoryRow, now: Date) {
  return row.public_at !== null && Date.parse(row.public_at) <= +now
    && (row.enrichment_status === "done" || row.enrichment_status === "fallback");
}

function storyView(row: StoryRow, catalog: SourceRow[], origin: string, now: Date) {
  if (!released(row, now)) return null;
  const original = cleanLink(row.canonical_url);
  const publisher = catalog.find((source) => source.id === row.primary_source_id);
  const primary_source = publisher && sourceView(publisher);
  if (!original || !primary_source) return null;
  return {
    id: row.id, slug: row.slug, headline: row.headline, short_summary: row.short_summary,
    why_it_matters: row.enrichment_status === "done" ? row.why_it_matters : null,
    topics: row.topics, tier: row.tier, verdict: row.verdict,
    tone: row.tone, paywall: row.paywall, read_minutes: row.read_minutes,
    coverage_count: row.coverage_count, published_at: row.published_at,
    canonical_url: original, story_url: new URL("/story/" + row.slug, origin).href,
    source_url: original, primary_source,
    summary_kind: row.enrichment_status === "fallback"
      ? row.short_summary.trim() && row.short_summary.trim() !== "Summary unavailable." ? "source_excerpt" : "unavailable"
      : "enriched",
  };
}

function sources() {
  return readRows("rpc/news_source_catalog", { limit: "250" }, sourceRow);
}

function storyFilter(now: Date) {
  return { public_at: "lte." + now.toISOString(), enrichment_status: "in.(done,fallback)" };
}

async function storiesByIds(ids: string[], now: Date) {
  if (!ids.length) return [];
  return readRows("stories", {
    select: storyColumns, id: "in.(" + ids.join(",") + ")", limit: "30", ...storyFilter(now),
  }, storyRow);
}

function inRankOrder(ids: string[], rows: StoryRow[], catalog: SourceRow[], origin: string, now: Date) {
  const indexed = new Map(rows.map((row) => [row.id, row]));
  return [...new Set(ids)].flatMap((id) => {
    const row = indexed.get(id);
    const view = row && storyView(row, catalog, origin, now);
    return view ? [view] : [];
  });
}

const coverageRow = z.object({ story_id: id, slug, name: z.string(), tier, url: z.string() });

async function daily(day: string, size: number, request: Request, now: Date, includeCoverage = false) {
  const [digest] = await readRows("digests", {
    select: "digest_date,state,story_ids,finalised_at", digest_date: "eq." + day, state: "eq.final", limit: "1",
  }, digestRow);
  if (!digest || digest.digest_date !== day || digest.state !== "final"
    || !digest.finalised_at || Date.parse(digest.finalised_at) > +now) {
    return { digest_date: day, state: "pending", story_ids: [], stories: [] };
  }
  const [rows, catalog] = digest.story_ids.length
    ? await Promise.all([storiesByIds(digest.story_ids, now), sources()]) : [[], []];
  const ranked = inRankOrder(digest.story_ids, rows, catalog, siteOrigin(request), now).slice(0, size);
  const covered = includeCoverage ? ranked.filter(({ coverage_count }) => coverage_count > 1) : [];
  const links = covered.length ? await readRows("rpc/news_story_coverage", {
    p_story_ids: "{" + covered.map(({ id }) => id).join(",") + "}",
  }, coverageRow).catch(() => []) : [];
  const stories = ranked.map((story) => {
    const coverage = links.flatMap((item) => {
      if (item.story_id !== story.id || item.slug === story.primary_source.slug) return [];
      const url = cleanLink(item.url);
      return url ? [{ slug: item.slug, name: item.name, tier: item.tier, url }] : [];
    });
    return coverage.length ? { ...story, coverage } : story;
  });
  return { digest_date: day, state: "final", story_ids: stories.map((item) => item.id), stories };
}

async function respond(work: (now: Date) => Promise<Response>) {
  const now = new Date();
  try {
    return await work(now);
  } catch (error) {
    const problem = error instanceof Problem ? error : new Problem(503, "service_unavailable");
    return Response.json({ error: { code: problem.code }, generated_at: now.toISOString() }, {
      status: problem.status, headers: { ...cors, "Cache-Control": "no-store" },
    });
  }
}

function json(data: object, now: Date, cache = publicCache) {
  return Response.json({ ...data, generated_at: now.toISOString() }, {
    headers: { ...cors, "Cache-Control": cache },
  });
}

export function options() {
  return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Max-Age": "3600" } });
}

export function getDigest(request: Request) {
  return respond(async (now) => {
    const params = query(request, digestQuery);
    const today = londonDate(now);
    const day = params.date ?? today;
    if (day > today) throw new Problem(400, "invalid_query");
    const value = await daily(day, params.size, request, now, true);
    return json(value, now, value.state === "pending" ? "no-store" : publicCache);
  });
}

export function getStories(request: Request) {
  return respond(async (now) => {
    const filters = query(request, listQuery);
    const scope = JSON.stringify([filters.topic, filters.tier, filters.source, filters.q].map((item) => item ?? null));
    const cursor = filters.cursor ? decodeCursor(filters.cursor, scope) : null;
    if (cursor && Date.parse(cursor.at) > +now) throw new Problem(400, "invalid_cursor");
    const catalog = await sources();
    const source = filters.source ? catalog.find(({ slug }) => slug === filters.source) : null;
    if (filters.source && !source) return json({ stories: [], next_cursor: null }, now);
    const params: Record<string, string> = { p_limit: String(filters.limit + 1), order: "public_at.desc,id.desc" };
    if (filters.topic) params.p_topic = filters.topic;
    if (filters.tier) params.p_tier = filters.tier;
    if (filters.q) params.p_q = filters.q;
    if (source) params.p_source = source.id;
    if (cursor) {
      params.p_before_at = cursor.at;
      params.p_before_id = cursor.id;
    }
    const rows = await readRows("rpc/news_story_page", params, storyRow);
    const page = rows.slice(0, filters.limit);
    const last = page.at(-1);
    const next = rows.length > filters.limit && last?.public_at
      ? Buffer.from(JSON.stringify({ at: last.public_at, id: last.id, scope } satisfies Cursor)).toString("base64url")
      : null;
    const stories = inRankOrder(page.map(({ id }) => id), page, catalog, siteOrigin(request), now);
    return json({ stories, next_cursor: next }, now);
  });
}

export function getStory(request: Request, context: { params: Promise<{ slug: string }> }) {
  return respond(async (now) => {
    query(request, noQuery);
    const parsed = slug.safeParse((await context.params).slug);
    if (!parsed.success) throw new Problem(400, "invalid_slug");
    const [row] = await readRows("stories", {
      select: storyColumns + ",deep_summary,key_points", slug: "eq." + parsed.data,
      limit: "1", ...storyFilter(now),
    }, detailRow);
    if (!row || row.slug !== parsed.data || !released(row, now)) throw new Problem(404, "story_not_found");
    const story = storyView(row, await sources(), siteOrigin(request), now);
    if (!story) throw new Problem(404, "story_not_found");
    const points = z.array(z.string().max(180)).length(3).safeParse(row.key_points);
    const hasDetails = row.enrichment_status === "done" && row.deep_summary && points.success;
    return json({ story: {
      ...story, deep_summary: hasDetails ? row.deep_summary : null, key_points: hasDetails ? points.data : null,
    } }, now);
  });
}

export function getSources(request: Request) {
  return respond(async (now) => {
    query(request, noQuery);
    const catalog = (await sources()).flatMap((item) => {
      const source = sourceView(item);
      return source ? [source] : [];
    });
    return json({ sources: catalog }, now);
  });
}

export function getRecap(request: Request) {
  return respond(async (now) => {
    const { week } = query(request, recapQuery);
    const today = londonDate(now);
    if (week && (week > today || new Date(week).getUTCDay() !== 1)) throw new Problem(400, "invalid_query");
    const [row] = await readRows("weekly_recaps", {
      select: "week_start,story_of_the_week_id,top_story_ids,ignore_list,intro_text,public_at",
      week_start: week ? "eq." + week : "lte." + today, public_at: "lte." + now.toISOString(),
      order: "week_start.desc", limit: "1",
    }, recapRow);
    if (!row || (week && row.week_start !== week) || row.week_start > today
      || !row.public_at || Date.parse(row.public_at) > +now) throw new Problem(404, "recap_not_found");
    // Only expose references which resolve through the same public story gate.
    const ignored = z.array(z.object({ story_id: id, reason: z.string().max(240) })).max(10)
      .safeParse(row.ignore_list);
    const ignore = ignored.success ? ignored.data : [];
    const ids = [...new Set([row.story_of_the_week_id, ...row.top_story_ids, ...ignore.map(({ story_id }) => story_id)]
      .filter((value): value is string => value !== null))];
    const [catalog, ...batches] = ids.length
      ? await Promise.all([sources(), storiesByIds(ids.slice(0, 30), now), storiesByIds(ids.slice(30), now)])
      : [[], []];
    const stories = inRankOrder(ids, batches.flat(), catalog, siteOrigin(request), now);
    const byId = new Map(stories.map((story) => [story.id, story]));
    return json({ recap: {
      week_start: row.week_start, intro_text: row.intro_text,
      story_of_the_week: row.story_of_the_week_id ? byId.get(row.story_of_the_week_id) ?? null : null,
      top_stories: [...new Set(row.top_story_ids)].flatMap((id) => byId.get(id) ?? []),
      ignore_list: ignore.filter(({ story_id }) => byId.has(story_id)),
    } }, now);
  });
}

export function getStatus(request: Request) {
  return respond(async (now) => {
    query(request, noQuery);
    const [health] = await readRows("rpc/news_health", { limit: "1" }, healthRow);
    if (!health) throw new Error();
    return json({ status: health }, now, "public, max-age=0, s-maxage=30, must-revalidate");
  });
}

function xml(value: string) {
  return value.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

export function getFeed(request: Request) {
  return respond(async (now) => {
    query(request, noQuery);
    const origin = siteOrigin(request);
    const digest = await daily(londonDate(now), 10, request, now);
    const lines = digest.stories.map((story) => [
      "<item><title>" + xml(story.headline) + "</title>",
      "<link>" + xml(story.source_url) + "</link>",
      '<guid isPermaLink="false">urn:uuid:' + story.id + "</guid>",
      "<description>" + xml(story.short_summary) + "</description>",
      '<source url="' + xml(story.primary_source.homepage_url) + '">' + xml(story.primary_source.name) + "</source>",
      story.published_at ? "<pubDate>" + new Date(story.published_at).toUTCString() + "</pubDate>" : "",
      "</item>",
    ].join(""));
    return new Response([
      '<?xml version="1.0" encoding="UTF-8"?>', '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>',
      "<title>" + xml(site.name) + "</title><link>" + xml(origin + "/") + "</link>",
      '<atom:link rel="self" type="application/rss+xml" href="' + xml(origin + "/feed.xml") + '"/>',
      "<description>" + xml(site.tagline) + "</description><language>en-gb</language>",
      "<lastBuildDate>" + now.toUTCString() + "</lastBuildDate>", ...lines, "</channel></rss>",
    ].join("\n"), {
      headers: {
        ...cors, "Content-Type": "application/rss+xml; charset=utf-8",
        "Cache-Control": digest.state === "pending" ? "no-store" : publicCache,
      },
    });
  });
}
