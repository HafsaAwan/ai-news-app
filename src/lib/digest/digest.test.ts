import { expect, test, vi } from "vitest";
import { groupArticles, choosePrimary, titlesMatch, type Article } from "./group";
import { assignTopics, buildDigest, londonDate, scoreGroup } from "./rank";
import { hackerNewsBoost } from "./hacker-news";

const now = new Date("2026-11-30T12:00:00Z");
const yesterday = new Date("2026-11-29T11:00:00Z");

function article(id: string, overrides: Partial<Article> = {}): Article {
  return {
    id, canonicalUrl: "https://example.com/" + id,
    title: "Claude Sonnet 4.5 improves software debugging accuracy",
    description: "A coding assistant benchmark.",
    publishedAt: yesterday, fetchedAt: now, wordCount: null,
    sourceId: id, sourceName: "Source " + id, tier: "news", ...overrides,
  };
}

function scored(item: Article, boost = 0) {
  return scoreGroup(groupArticles([item]).groups[0], now, boost);
}

test("canonical matches group across tiers and take precedence over titles and dates", () => {
  const first = article("first");
  const lab = article("lab", { canonicalUrl: first.canonicalUrl, tier: "lab",
    title: "A different headline", publishedAt: null });
  const curator = article("curator", { canonicalUrl: first.canonicalUrl, tier: "curator" });
  const result = groupArticles([first, lab, curator]);

  expect(result.groups).toHaveLength(1);
  expect(result.decisions.filter(({ reason }) => reason === "canonical")).toHaveLength(2);
  expect(choosePrimary(result.groups[0].articles).id).toBe("lab");
  expect(scoreGroup(result.groups[0], now).coverage).toBe(3);
});

test("chooses the earliest dated article at the highest tier and counts a publisher once", () => {
  const first = article("first", { tier: "lab", sourceId: "same" });
  const newer = article("newer", { tier: "lab", sourceId: "same", publishedAt: now });
  expect(choosePrimary([newer, first]).id).toBe(first.id);
  expect(scoreGroup(groupArticles([first, newer]).groups[0], now).coverage).toBe(1);
});

test("title matching is conservative across exactly 48 hours", () => {
  const left = article("first");
  const near = article("near", { title: "Claude Sonnet 4.5 improves software debugging accuracy again",
    publishedAt: new Date(+yesterday + 48 * 3600_000) });
  expect(titlesMatch(left, near)).toBe(true);
  expect(groupArticles([left, near]).groups).toHaveLength(1);
  expect(titlesMatch(left, { ...near, publishedAt: new Date(+near.publishedAt! + 1) })).toBe(false);
  expect(titlesMatch(left, { ...near, publishedAt: null })).toBe(false);
  expect(titlesMatch(left, { ...near, title: near.title.replace("4.5", "4.6") })).toBe(false);
  expect(titlesMatch(left, { ...near, title: "AI model launches and announces a new AI tool" })).toBe(false);
  expect(titlesMatch({ ...left, title: "Weekly Claude Sonnet software debugging updates" },
    { ...near, title: "Weekly Claude Sonnet software debugging updates" })).toBe(false);
});

test("does not link an ambiguous title to either existing story", () => {
  const first = article("first", { title: "Claude Sonnet software debugging accuracy enterprise" });
  const second = article("second", { title: "Claude Sonnet software debugging accuracy tutorial" });
  const ambiguous = article("third", { title: "Claude Sonnet software debugging accuracy" });
  const existing = [first, second].flatMap((item) =>
    groupArticles([item]).groups.map((group) => ({ ...group, existing: true })));
  expect(groupArticles([ambiguous], existing).decisions).toEqual([{ rawItemId: "third", reason: "new" }]);
});

test("repeated grouping keeps IDs and unique links, and protects locked stories", () => {
  const one = article("one");
  const two = article("two", { canonicalUrl: one.canonicalUrl });
  const original = groupArticles([one, two, one]);
  const saved = original.groups.map((group) => ({ ...group, existing: true }));
  const repeat = groupArticles([two, one, two], saved);
  expect(repeat.decisions).toEqual([]);
  expect(repeat.groups.map(({ id, articles }) => [id, articles.map((item) => item.id)]))
    .toEqual(original.groups.map(({ id, articles }) => [id, articles.map((item) => item.id)]));
  expect(groupArticles([article("extra", { canonicalUrl: one.canonicalUrl })],
    saved.map((group) => ({ ...group, locked: true })))).toEqual({
    groups: [], decisions: [{ rawItemId: "extra", reason: "protected" }],
  });
});

test("uses approved scoring weights and deterministic fallback verdicts", () => {
  const known = scored(article("lab", { publishedAt: now, tier: "lab" }), 9);
  expect(known).toMatchObject({ preliminary: 55, score: 70, paywall: "unknown", verdict: "read", importance: 3 });
  const wired = scored(article("wired", { publishedAt: now, canonicalUrl: "https://www.wired.com/story/example" }));
  expect(wired).toMatchObject({ preliminary: 23, score: 38, paywall: "metered", verdict: "skim" });
  expect(scored(article("thin", { description: "" })).verdict).toBe("skip");
  const primary = article("a", { publishedAt: now });
  const cross = ["b", "c", "d", "e", "f"].map((id) => article(id, { canonicalUrl: primary.canonicalUrl, publishedAt: now }));
  expect(scoreGroup(groupArticles([primary, ...cross]).groups[0], now)).toMatchObject({
    coverage: 6, preliminary: 45, importance: 4, verdict: "read", score: 65,
  });
});

test("only dated stories in the 48-hour window can fill the digest", () => {
  const old = scored(article("old", { publishedAt: new Date(+now - 49 * 3600_000), tier: "lab" }));
  const undated = scored(article("undated", { publishedAt: null, tier: "lab" }));
  const future = scored(article("future", { publishedAt: new Date(+now + 1), tier: "lab" }));
  const boundary = scored(article("boundary", { publishedAt: new Date(+now - 48 * 3600_000) }));
  const thin = scored(article("thin", { description: "" }));
  expect(buildDigest([old, undated, future, boundary, thin]).map(({ group }) => group.id)).toEqual(["boundary"]);
});

test("uses London midnight in winter and summer", () => {
  expect(londonDate(new Date("2026-01-01T23:59:59Z"))).toBe("2026-01-01");
  expect(londonDate(new Date("2026-01-02T00:00:00Z"))).toBe("2026-01-02");
  expect(londonDate(new Date("2026-07-01T22:59:59Z"))).toBe("2026-07-01");
  expect(londonDate(new Date("2026-07-01T23:00:00Z"))).toBe("2026-07-02");
});

test("assigns at most three configured topics from article evidence", () => {
  expect(assignTopics("AI Agent and Coding Assistant", "AI regulation, research paper and funding"))
    .toEqual(["agents", "developer_tools", "research"]);
  expect(assignTopics("General update", "")).toEqual([]);
});

test.each([
  ["Introducing harness adapters", "", ["developer_tools"]],
  ["Trump threatens a tax for moving AI data centers outside the US", "", ["business", "policy"]],
  ["Family sues school after false AI gun alert", "", ["safety", "society"]],
  ["A new reasoning model for scientific discovery", "The team released open weights.", ["models", "research", "open_source"]],
] as const)("classifies representative headline %s", (title, description, expected) => {
  expect(assignTopics(title, description)).toEqual(expected);
});

test("groups cross-publisher reports while keeping a similar unrelated event separate on repeat", () => {
  const lab = article("lab", { tier: "lab",
    title: "OpenAI launches ChatGPT voice mode for European schools" });
  const coverage = article("coverage", {
    title: "ChatGPT voice mode comes to European schools, OpenAI says",
  });
  const unrelated = article("unrelated", {
    title: "OpenAI launches ChatGPT voice mode for American hospitals",
  });
  const first = groupArticles([lab, coverage, unrelated]);
  expect(first.groups.map(({ articles }) => articles.length).sort()).toEqual([1, 2]);
  expect(first.decisions).toContainEqual({ rawItemId: "lab", reason: "title" });
  const grouped = first.groups.find(({ articles }) => articles.length === 2)!;
  expect(choosePrimary(grouped.articles).id).toBe("lab");
  expect(scoreGroup(grouped, now).coverage).toBe(2);

  const repeat = groupArticles([unrelated, lab, coverage],
    first.groups.map((group) => ({ ...group, existing: true })));
  expect(repeat.decisions).toEqual([]);
  expect(repeat.groups.map(({ id }) => id).sort()).toEqual(first.groups.map(({ id }) => id).sort());
});

test.each([
  ["AutoFA: Towards Targeted AI Improvement", "An evaluation method tested in controlled experiments.", ["research"]],
  ["Edge AI in wonderland", "A look at on-device inference and edge deployment.", ["developer_tools"]],
  ["Import AI 483: Google's self-healing datacenter; autonomous electrical engineering; AI and the scientific method",
    "", ["research", "business"]],
  ["OpenAI says Apple is trying to crush its hardware ambitions", "The firms are competing in consumer hardware.",
    ["business", "products"]],
  ["Here's what you need to know about AI's potential threat to encryption", "", ["safety"]],
  ["Apple's improving Siri AI responses through licensing deals with several news publishers", "",
    ["products", "business"]],
  ["Anthropic's CEO is still calling for someone to put the brakes on AI",
    "He called for AI oversight and warned about frontier AI risks.", ["policy", "safety"]],
  ["An Actual End-to-End Encrypted AI Chatbot Has Arrived—Sort Of",
    "The service runs a language model.", ["products", "safety"]],
] as const)("classifies preview headline %s using available metadata", (title, description, expected) => {
  expect(assignTopics(title, description)).toEqual(expected);
});

test("leaves an ambiguous headline unclassified and uses evidence from a linked report", () => {
  const primary = article("lab", { tier: "lab", title: "Edge AI in wonderland", description: "" });
  const secondary = article("news", { canonicalUrl: primary.canonicalUrl, title: "An update",
    description: "The runtime supports on-device inference." });
  expect(assignTopics(primary.title, primary.description)).toEqual([]);
  expect(scoreGroup(groupArticles([primary, secondary]).groups[0], now).topics).toEqual(["developer_tools"]);
});

test("repeated digests are deterministic and keep variety in the first five without duplicating IDs", () => {
  const names = ["AI agent", "Coding assistant", "AI regulation", "Research paper", "Funding"];
  const candidates = Array.from({ length: 40 }, (_, index) => scored(article(String(index), {
    title: names[index % names.length], tier: "news",
    description: "Article description.",
  })));
  const digest = buildDigest([...candidates, candidates[0]]);
  expect(digest).toHaveLength(30);
  expect(new Set(digest.map(({ group }) => group.id)).size).toBe(30);
  expect(new Set(digest.slice(0, 5).map((item) => item.topics[0])).size).toBe(5);
  expect(buildDigest([...candidates].reverse())).toEqual(digest);
});

test("diversity only promotes nearby preliminary scores and gives no boost to empty topics", () => {
  const candidate = (id: string, preliminary: number, topic: "models" | "safety" | "research" | null) => ({
    ...scored(article(id)), preliminary, score: preliminary + 15, topics: topic ? [topic] : [],
  });
  const strongest = candidate("strongest", 50, "models");
  const repeated = candidate("repeated", 47.92, "models");
  const freshTopic = candidate("nearby", 43, "safety");
  const weaker = candidate("weaker", 19.9, "research");
  const unclassified = candidate("unclassified", 42, null);
  expect(buildDigest([weaker, repeated, strongest, freshTopic, unclassified]).map(({ group }) => group.id))
    .toEqual(["strongest", "nearby", "repeated", "unclassified", "weaker"]);
});

test("uses the documented search API and only boosts URL matches", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ hits: [
    { url: "https://example.com/article?utm_campaign=x", points: 200 },
    { url: "https://example.com/different", points: 500 },
  ] }));
  const url = "https://example.com/article";
  await expect(hackerNewsBoost(url, fetcher)).resolves.toBe(5);
  expect(fetcher).toHaveBeenCalledOnce();
  const [endpoint, init] = fetcher.mock.calls[0];
  expect(String(endpoint)).toMatch(/^https:\/\/hn\.algolia\.com\/api\/v1\/search\?/);
  expect(init?.redirect).toBe("error");
  await expect(hackerNewsBoost("https://example.com/another",
    vi.fn<typeof fetch>().mockResolvedValue(Response.json({ hits: [{ url, points: 90 }] })))).resolves.toBe(0);
});

test("handles Hacker News errors without inventing a boost", async () => {
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("Offline"));
  await expect(hackerNewsBoost("https://example.com/article", fetcher)).resolves.toBeNull();
  await expect(hackerNewsBoost("https://example.com/article",
    vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 })))).resolves.toBeNull();
});
