import weights from "../../../config/scoring.json";
import storySignals from "../../../config/story-topic-signals.json";
import { classifyPaywall, keywords, storyTopics, topics } from "../source-config";
import { choosePrimary, type Article, type StoryGroup } from "./group";

const hour = 60 * 60 * 1000;
export const freshnessMs = weights.freshness.hours * hour;
export type Verdict = "read" | "skim" | "skip";

export function londonDate(now: Date) {
  const fields = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (name: string) => fields.find(({ type }) => type === name)?.value;
  return [get("year"), get("month"), get("day")].join("-");
}

function words(value: string) {
  return " " + value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
}

const topicTerms = topics.map(({ id }, index) => ({
  id, index, terms: [...new Set([...keywords.topicSignals[id], ...storySignals[id]].map(words))],
}));

export function assignTopics(
  title: string,
  description: string,
  related: Pick<Article, "title" | "description">[] = [],
) {
  const evidence = [{ title, description }, ...related].map((article) => ({
    headline: words(article.title), body: words(article.description),
  }));
  const ranked = topicTerms.map(({ id, index, terms }) => ({
    id, index, score: evidence.reduce((best, { headline, body }) => Math.max(best,
      terms.reduce((count, term) => count + (headline.includes(term) ? 2 : body.includes(term) ? 1 : 0), 0)), 0),
  }));
  return storyTopics.parse(ranked.filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index).slice(0, 3).map(({ id }) => id));
}

const clamp = (value: number) => Math.max(0, Math.min(100, Math.round(value * 100) / 100));

export function fallbackImportance(tier: Article["tier"], coverage: number, description: string) {
  return coverage >= 3 ? 4 : tier === "lab" || coverage === 2 ? 3
    : tier === "curator" || description ? 3 : 2;
}

export function finishScore(preliminary: number, importance: number, tier: Article["tier"]) {
  const verdict: Verdict = importance >= 4 || (tier === "lab" && importance >= 3)
    ? "read" : importance === 3 ? "skim" : "skip";
  return { verdict, score: clamp(preliminary + Math.min(weights.importance.max, importance * weights.importance.perLevel)) };
}

export function scoreGroup(group: StoryGroup, now: Date, hnPoints = group.hnPoints) {
  const primary = choosePrimary(group.articles);
  const coverage = new Set(group.articles.map(({ sourceId }) => sourceId)).size;
  const age = primary.publishedAt ? +now - +primary.publishedAt : Infinity;
  const fresh = age >= 0 && age <= freshnessMs;
  const paywall = classifyPaywall(primary.canonicalUrl);
  const preliminary = weights.tier[primary.tier]
    + Math.min(weights.coverage.max, (coverage - 1) * weights.coverage.perAdditionalSource)
    + (fresh ? weights.freshness.max * (1 - age / freshnessMs) : 0)
    + Math.min(weights.hackerNews.max, Math.max(0, hnPoints))
    + weights.paywall[paywall];
  const importance = fallbackImportance(primary.tier, coverage, primary.description);
  return {
    group, primary, coverage, fresh, paywall, importance, hnPoints,
    topics: assignTopics(primary.title, primary.description, group.articles.filter(({ id }) => id !== primary.id)),
    preliminary: clamp(preliminary),
    ...finishScore(clamp(preliminary), importance, primary.tier),
  };
}

export type RankedStory = ReturnType<typeof scoreGroup>;

export function buildDigest(candidates: RankedStory[]) {
  const ranked = candidates.filter(({ fresh, verdict }) => fresh && verdict !== "skip")
    .sort((a, b) => b.preliminary - a.preliminary
      || (b.primary.publishedAt?.getTime() ?? 0) - (a.primary.publishedAt?.getTime() ?? 0)
      || a.group.id.localeCompare(b.group.id));
  const seen = new Set<string>();
  const remaining = ranked.filter((candidate) => {
    if (seen.has(candidate.group.id)) return false;
    seen.add(candidate.group.id);
    return true;
  });
  return diversify(remaining.map((story) => ({ story, topics: story.topics, rankScore: story.preliminary })))
    .slice(0, weights.digest.maxStories).map(({ story }) => story);
}

export function diversify<T extends { topics: string[]; rankScore: number }>(ranked: T[]) {
  const remaining = [...ranked];
  const first: T[] = [];
  const clusters = new Set<string>();
  while (first.length < weights.digest.varietySlots && remaining.length) {
    const floor = remaining[0].rankScore - weights.digest.varietyMaxGap;
    const index = remaining.findIndex(({ topics, rankScore }) =>
      topics[0] !== undefined && !clusters.has(topics[0]) && rankScore >= floor);
    const [choice] = remaining.splice(Math.max(0, index), 1);
    if (choice.topics[0]) clusters.add(choice.topics[0]);
    first.push(choice);
  }
  return [...first, ...remaining];
}
