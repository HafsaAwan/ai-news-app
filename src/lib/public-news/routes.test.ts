import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { XMLValidator } from "fast-xml-parser";
import { GET as digest, OPTIONS as preflight } from "../../app/api/v1/digest/route";
import { GET as stories } from "../../app/api/v1/stories/route";
import { GET as detail } from "../../app/api/v1/stories/[slug]/route";
import { GET as sources } from "../../app/api/v1/sources/route";
import { GET as recap } from "../../app/api/v1/recap/route";
import { GET as status } from "../../app/api/v1/status/route";
import { GET as rss } from "../../app/feed.xml/route";

vi.mock("../../config/site", () => ({
  site: { name: "AI News App", tagline: "A calm daily deck.", url: "https://news.example.org" },
}));

const now = "2026-07-05T23:30:00.000Z"; // Monday in London.
const day = "2026-07-06";
const releasedAt = "2026-07-05T23:15:33.123456+00:00";
const sourceId = "00000000-0000-4000-8000-000000000001";
const first = "00000000-0000-4000-8000-000000000010";
const second = "00000000-0000-4000-8000-000000000009";
const third = "00000000-0000-4000-8000-000000000008";
const publisher = {
  id: sourceId, slug: "example-journal", name: "Example & Journal", homepage_url: "https://journal.example.org/",
  tier: "news", enabled: true, etag: "private", feed_url: "https://journal.example.org/rss",
};
const item = {
  id: first, slug: "robotics-research", headline: "New robotics project", short_summary: "The team introduced a robotics project.",
  why_it_matters: null, topics: ["research"], tier: "news", verdict: "skim", tone: "normal",
  paywall: "unknown", read_minutes: 2, coverage_count: 1, published_at: "2026-07-05T18:00:00Z",
  public_at: releasedAt, canonical_url: "https://journal.example.org/robotics?edition=uk&section=science",
  primary_source_id: sourceId, enrichment_status: "done", deep_summary: "One useful detail.",
  key_points: ["A", "B", "C"], hn_points: 50, score: 99, enrichment_evidence_hash: "private",
};
const fallback = {
  ...item, id: second, slug: "explaining-robots", headline: "Robots & research",
  short_summary: "Source excerpt: The researchers published their results.", enrichment_status: "fallback",
};
const final = { digest_date: day, state: "final", finalised_at: "2026-07-05T23:20:00Z", story_ids: [second, first] };

const request = (path: string) => new Request("https://news.example.org" + path);
const story = (slug: string) => detail(request("/api/v1/stories/" + slug), { params: Promise.resolve({ slug }) });
const fetcher = vi.fn<typeof fetch>();
const paths = () => fetcher.mock.calls.map(([url]) => new URL(String(url)));
function database(data: Record<string, unknown>) {
  fetcher.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://database.example.org");
    expect(init?.method).toBe("GET");
    expect(init?.headers).toEqual({ apikey: "sb_publishable_fixture" });
    const payload = data[url.pathname];
    return Response.json(typeof payload === "function" ? payload(url) : payload ?? []);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://database.example.org");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_fixture");
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("returns the released top five in digest order using the London date and strips private fields", async () => {
  const ordered = [fallback, item, ...[3, 4, 5, 6].map((n) => ({
    ...item, id: "00000000-0000-4000-8000-00000000001" + n, slug: "story-" + n,
  }))];
  database({ "/rest/v1/digests": [{ ...final, story_ids: ordered.map(({ id }) => id) }],
    "/rest/v1/stories": [...ordered].reverse(), "/rest/v1/rpc/news_source_catalog": [publisher] });
  const response = await digest(request("/api/v1/digest?size=5"));
  expect(response.status).toBe(200);
  expect(paths()[0].searchParams.get("digest_date")).toBe("eq." + day);
  expect(paths()[0].searchParams.get("state")).toBe("eq.final");
  expect(response.headers.get("cache-control")).toContain("s-maxage=60");
  const body = await response.json();
  expect(body).toMatchObject({ digest_date: day, state: "final", generated_at: now,
    story_ids: ordered.slice(0, 5).map(({ id }) => id) });
  expect(body.stories[0]).toMatchObject({
    slug: fallback.slug, summary_kind: "source_excerpt", source_url: fallback.canonical_url,
    story_url: "https://news.example.org/story/" + fallback.slug, primary_source: { slug: publisher.slug },
  });
  expect(body.stories[0]).not.toHaveProperty("hn_points");
  expect(body.stories[0]).not.toHaveProperty("public_at");
  expect(body.stories[0].primary_source).not.toHaveProperty("feed_url");
});

test.each([[], [{ ...final, state: "provisional", finalised_at: null }]])(
  "returns an empty pending contract for absent or provisional digests %#", async (...args) => {
    database({ "/rest/v1/digests": args });
    const response = await digest(request("/api/v1/digest"));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ digest_date: day, state: "pending", story_ids: [], stories: [], generated_at: now });
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

test("omits pending, unreleased and unsafe linked stories from a final digest", async () => {
  const badLink = { ...item, id: "00000000-0000-4000-8000-000000000011", canonical_url: "javascript:alert(1)" };
  database({
    "/rest/v1/digests": [{ ...final, story_ids: [first, second, third, badLink.id] }],
    "/rest/v1/stories": [{ ...item, public_at: null }, fallback,
      { ...item, id: third, enrichment_status: "pending" }, badLink],
    "/rest/v1/rpc/news_source_catalog": [publisher],
  });
  expect(await (await digest(request("/api/v1/digest"))).json()).toMatchObject({ story_ids: [second] });
});

test("adds verified secondary source links only to released digest stories", async () => {
  database({
    "/rest/v1/digests": [final],
    "/rest/v1/stories": [{ ...item, coverage_count: 2 }, { ...fallback, public_at: null }],
    "/rest/v1/rpc/news_source_catalog": [publisher],
    "/rest/v1/rpc/news_story_coverage": [
      { story_id: first, slug: publisher.slug, name: publisher.name, tier: publisher.tier, url: item.canonical_url },
      { story_id: first, slug: "other-journal", name: "Other Journal", tier: "news",
        url: "https://other.example.org/story", description: "private" },
      { story_id: first, slug: "bad-link", name: "Bad Link", tier: "news", url: "file:///draft" },
      { story_id: second, slug: "unreleased-link", name: "Not public", tier: "news", url: "https://example.org/draft" },
    ],
  });
  const response = await (await digest(request("/api/v1/digest"))).json();
  expect(response.story_ids).toEqual([first]);
  expect(response.stories[0].coverage).toEqual([{
    slug: "other-journal", name: "Other Journal", tier: "news", url: "https://other.example.org/story",
  }]);
  const requestUrl = paths().find(({ pathname }) => pathname.endsWith("/news_story_coverage"));
  expect(requestUrl?.searchParams.get("p_story_ids")).toBe("{" + first + "}");
});

test("filters by topic, tier, publisher slug and search, and forwards a deterministic cursor", async () => {
  const observed: URL[] = [];
  database({
    "/rest/v1/rpc/news_source_catalog": [publisher],
    "/rest/v1/rpc/news_story_page": (url: URL) => {
      observed.push(url);
      return url.searchParams.has("p_before_id") ? [fallback] : [item, fallback];
    },
  });
  const path = "/api/v1/stories?topic=research&tier=news&source=example-journal&q=robot&limit=1";
  const page = await (await stories(request(path))).json();
  expect(page.stories.map(({ id }: { id: string }) => id)).toEqual([first]);
  expect(Object.fromEntries(observed[0].searchParams)).toMatchObject({
    p_topic: "research", p_tier: "news", p_source: sourceId, p_q: "robot", p_limit: "2",
  });
  const last = await (await stories(request(path + "&cursor=" + page.next_cursor))).json();
  expect(last.stories.map(({ id }: { id: string }) => id)).toEqual([second]);
  expect(last.next_cursor).toBeNull();
  expect(observed[1].searchParams.get("p_before_at")).toBe(releasedAt);
  expect(observed[1].searchParams.get("p_before_id")).toBe(first);
  expect((await stories(request(path.replace("q=robot", "q=policy") + "&cursor=" + page.next_cursor))).status).toBe(400);
});

test("rejects invalid and repeated parameters before database reads", async () => {
  for (const path of ["/api/v1/digest?size=31", "/api/v1/digest?date=2026-02-30",
    "/api/v1/digest?date=2026-07-07", "/api/v1/digest?size=2&size=3"]) {
    expect((await digest(request(path))).status).toBe(400);
  }
  for (const path of ["/api/v1/stories?topic=not-a-topic", "/api/v1/stories?limit=0",
    "/api/v1/stories?cursor=broken", "/api/v1/stories?q=%00", "/api/v1/stories?secret=1"]) {
    expect((await stories(request(path))).status).toBe(400);
  }
  expect((await recap(request("/api/v1/recap?week=2026-07-05"))).status).toBe(400);
  expect((await story("invalid slug")).status).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
});

test("handles an empty story catalog, source catalog and recap", async () => {
  database({});
  expect(await (await stories(request("/api/v1/stories"))).json()).toEqual({ stories: [], next_cursor: null, generated_at: now });
  expect(await (await sources(request("/api/v1/sources"))).json()).toEqual({ sources: [], generated_at: now });
  expect((await story(item.slug)).status).toBe(404);
  expect((await recap(request("/api/v1/recap"))).status).toBe(404);
});

test("serves released details, allows fallback and rejects missing, future or unpublished stories", async () => {
  for (const row of [{ ...item, public_at: "2026-07-06T00:00:00Z" }, { ...item, public_at: null }]) {
    database({ "/rest/v1/stories": [row] });
    expect((await story(item.slug)).status).toBe(404);
  }
  database({ "/rest/v1/stories": [item], "/rest/v1/rpc/news_source_catalog": [publisher] });
  expect(await (await story(item.slug)).json()).toMatchObject({
    story: { summary_kind: "enriched", deep_summary: item.deep_summary, key_points: ["A", "B", "C"] },
  });
  database({ "/rest/v1/stories": [fallback], "/rest/v1/rpc/news_source_catalog": [publisher] });
  expect(await (await story(fallback.slug)).json()).toMatchObject({
    story: { summary_kind: "source_excerpt", deep_summary: null, key_points: null },
  });
});

test("recap keeps only approved fields and released story references", async () => {
  const row = { week_start: day, story_of_the_week_id: first, top_story_ids: [second, first],
    public_at: releasedAt, intro_text: "A week in robotics",
    ignore_list: [{ story_id: first, reason: "Repeated coverage", token: "private" }, { story_id: second, reason: "Draft" }] };
  database({ "/rest/v1/weekly_recaps": [{ ...row, public_at: null }] });
  expect((await recap(request("/api/v1/recap"))).status).toBe(404);
  database({
    "/rest/v1/weekly_recaps": [row], "/rest/v1/stories": [item, { ...fallback, public_at: null }],
    "/rest/v1/rpc/news_source_catalog": [publisher],
  });
  const { recap: result } = await (await recap(request("/api/v1/recap?week=" + day))).json();
  expect(result.story_of_the_week.id).toBe(first);
  expect(result.top_stories.map(({ id }: { id: string }) => id)).toEqual([first]);
  expect(result.ignore_list).toEqual([{ story_id: first, reason: "Repeated coverage" }]);
  expect(result).not.toHaveProperty("public_at");
});

test("RSS escapes all XML text, uses original links and stable story GUIDs, and excludes drafts", async () => {
  database({ "/rest/v1/digests": [final], "/rest/v1/stories": [
    { ...item, public_at: null },
    { ...fallback, headline: 'One & <two> "three"', short_summary: "Excerpt <tag> & content\u0001" },
  ], "/rest/v1/rpc/news_source_catalog": [publisher] });
  const response = await rss(request("/feed.xml"));
  const body = await response.text();
  expect(response.headers.get("content-type")).toContain("application/rss+xml");
  expect(XMLValidator.validate(body)).toBe(true);
  expect(body).toContain("One &amp; &lt;two&gt; &quot;three&quot;");
  expect(body).toContain("Example &amp; Journal");
  expect(body).toContain("&amp;section=science");
  expect(body).toContain("urn:uuid:" + second);
  expect(body).not.toContain(first);
  database({ "/rest/v1/digests": [{ ...final, state: "provisional" }] });
  expect(await (await rss(request("/feed.xml"))).text()).not.toContain("<item>");
});

test("status exposes only aggregate health, with public cache and CORS headers", async () => {
  const health = { enabled_feeds: 0, healthy_feeds: 0, unhealthy_feeds: 0, unchecked_feeds: 0,
    last_fetch_at: null, last_feed_success_at: null, last_digest_build_at: null };
  database({ "/rest/v1/rpc/news_health": [{ ...health, raw_error: "private", ai_usage: "private", token: "private" }] });
  const response = await status(request("/api/v1/status"));
  expect(await response.json()).toEqual({ generated_at: now, status: health });
  expect(paths().map(({ pathname }) => pathname)).toEqual(["/rest/v1/rpc/news_health"]);
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  expect(response.headers.get("cache-control")).toContain("s-maxage=30");
  expect(preflight().status).toBe(204);
  expect(preflight().headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
});

test("database errors are generic, uncached, and never echo credentials", async () => {
  fetcher.mockResolvedValue(new Response("internal error and private token", { status: 500 }));
  const response = await status(request("/api/v1/status"));
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ generated_at: now, error: { code: "service_unavailable" } });
  fetcher.mockClear();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_secret_fixture");
  expect((await status(request("/api/v1/status"))).status).toBe(503);
  expect(fetcher).not.toHaveBeenCalled();
});

test("accepts a publishable key from the legacy anon variable", async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "sb_publishable_fixture");
  database({ "/rest/v1/rpc/news_source_catalog": [publisher] });
  expect((await sources(request("/api/v1/sources"))).status).toBe(200);
  expect(fetcher).toHaveBeenCalledOnce();
});

test("uses bearer authentication only for a legacy anon JWT and rejects elevated keys", async () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
  const jwt = (role: string) => "header." + Buffer.from(JSON.stringify({ role })).toString("base64url") + ".signature";
  const anon = jwt("anon");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", anon);
  fetcher.mockResolvedValueOnce(Response.json([]));
  expect((await sources(request("/api/v1/sources"))).status).toBe(200);
  expect(fetcher.mock.calls[0][1]?.headers).toEqual({ apikey: anon, Authorization: "Bearer " + anon });
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", jwt("service_role"));
  expect((await sources(request("/api/v1/sources"))).status).toBe(503);
  expect(fetcher).toHaveBeenCalledOnce();
});

test("development diagnostics distinguish failure categories using only safe metadata", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "postgresql://private.example.org/database");
    await sources(request("/api/v1/sources"));
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://database.example.org");
    fetcher.mockRejectedValueOnce(new Error("secret transport message"));
    await sources(request("/api/v1/sources"));
    for (const [statusCode, code] of [[401, "PGRST301"], [403, "42501"], [404, "PGRST202"]] as const) {
      fetcher.mockResolvedValueOnce(Response.json({ code, message: "secret database message" }, { status: statusCode }));
      await sources(request("/api/v1/sources"));
    }
    expect(warn.mock.calls).toEqual([
      ["[public-news]", { resource: "rpc/news_source_catalog", category: "configuration" }],
      ["[public-news]", { resource: "rpc/news_source_catalog", category: "network" }],
      ["[public-news]", { resource: "rpc/news_source_catalog", category: "authentication", status: 401, code: "PGRST301" }],
      ["[public-news]", { resource: "rpc/news_source_catalog", category: "permission", status: 403, code: "42501" }],
      ["[public-news]", { resource: "rpc/news_source_catalog", category: "database", status: 404, code: "PGRST202" }],
    ]);
  } finally {
    warn.mockRestore();
  }
});
