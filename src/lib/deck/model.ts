import { z } from "zod";
import topicConfig from "../../../config/topics.json";

export const TOPICS = new Map(topicConfig.map(({ id, label }) => [id, label]));
export const DAILY_LIMIT = 30;

const webLink = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password;
});
const tier = z.enum(["lab", "curator", "news"]);
const publisher = z.object({ slug: z.string(), name: z.string(), tier });
const coverage = publisher.extend({ url: webLink });
export const cardSchema = z.object({
  id: z.uuid(), slug: z.string(), headline: z.string(), short_summary: z.string(),
  why_it_matters: z.string().nullable(), topics: z.array(z.string()).max(3),
  tier, verdict: z.enum(["read", "skim", "skip"]), tone: z.enum(["normal", "serious"]),
  paywall: z.enum(["free", "metered", "paywalled", "unknown"]),
  read_minutes: z.number().int().positive(), coverage_count: z.number().int().positive(),
  source_url: webLink, primary_source: publisher, coverage: z.array(coverage).optional(),
  summary_kind: z.enum(["enriched", "source_excerpt", "unavailable"]),
});
export const digestSchema = z.object({
  digest_date: z.iso.date(), state: z.enum(["pending", "final"]),
  stories: z.array(cardSchema).max(DAILY_LIMIT),
});
export type Card = z.infer<typeof cardSchema>;
export type DeckDigest = z.infer<typeof digestSchema>;

const size = z.union([z.literal(5), z.literal(10), z.literal(15)]);
export type DeckSize = z.infer<typeof size>;
const savedStory = z.object({ id: z.uuid(), title: z.string(), source: z.string(), url: webLink });
const session = z.object({
  date: z.iso.date(), seen: z.array(z.uuid()).max(DAILY_LIMIT),
  target: z.number().int().min(5).max(DAILY_LIMIT),
});
const profileSchema = z.object({
  version: z.literal(2), size, saved: z.array(savedStory),
  mutedSources: z.array(z.string()), mutedTopics: z.array(z.string()), day: session,
});
export type Profile = z.infer<typeof profileSchema>;

export function londonDay(now: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  return ["year", "month", "day"].map((type) => parts.find((item) => item.type === type)?.value).join("-");
}

export function onDay(profile: Profile, date: string): Profile {
  return profile.day.date === date ? profile : {
    ...profile, day: { date, seen: [], target: profile.size },
  };
}

type StorageAccess = () => Pick<Storage, "getItem" | "setItem">;
export function readProfile(access: StorageAccess, key: string, date: string, preview = false): Profile {
  try {
    const raw = access().getItem(key);
    const stored: unknown = raw ? JSON.parse(raw) : null;
    const legacy = profileSchema.extend({ version: z.literal(1) }).safeParse(stored);
    const parsed = profileSchema.safeParse(legacy.success ? {
      ...legacy.data, version: 2,
      day: preview ? { ...legacy.data.day, target: legacy.data.size } : legacy.data.day,
    } : stored);
    if (parsed.success) return onDay(parsed.data, date);
  } catch {
    // The deck works in memory if the browser blocks storage.
  }
  return { version: 2, size: 10, saved: [], mutedSources: [], mutedTopics: [],
    day: { date, seen: [], target: 10 } };
}

export function resetReading(profile: Profile): Profile {
  return { ...profile, day: { ...profile.day, seen: [], target: profile.size } };
}

export function writeProfile(access: StorageAccess, key: string, profile: Profile) {
  try {
    access().setItem(key, JSON.stringify(profile));
  } catch {
    // A storage error must not stop reading.
  }
}

export function availableStories(cards: Card[], profile: Profile) {
  const ids = new Set<string>();
  return cards.filter((story) => {
    if (ids.has(story.id) || profile.mutedSources.includes(story.primary_source.slug)
      || story.topics.some((topic) => profile.mutedTopics.includes(topic))) return false;
    ids.add(story.id);
    return true;
  }).slice(0, DAILY_LIMIT);
}

export function bonus(profile: Profile, available: number): Profile {
  const previous = Math.min(profile.day.target, available);
  if (previous >= available || previous >= DAILY_LIMIT) return profile;
  return {
    ...profile, day: { ...profile.day, target: Math.min(DAILY_LIMIT, previous + 5) },
  };
}

export function toggleSaved(profile: Profile, story: Card): Profile {
  const exists = profile.saved.some(({ id }) => id === story.id);
  return {
    ...profile, saved: exists ? profile.saved.filter(({ id }) => id !== story.id) : [
      ...profile.saved, { id: story.id, title: story.headline, url: story.source_url, source: story.primary_source.name },
    ],
  };
}

export function markSeen(profile: Profile, id: string): Profile {
  if (profile.day.seen.length >= DAILY_LIMIT || profile.day.seen.includes(id)) return profile;
  return { ...profile, day: { ...profile.day, seen: [...profile.day.seen, id] } };
}