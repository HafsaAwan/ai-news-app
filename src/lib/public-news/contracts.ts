import { z } from "zod";
import { topics } from "../source-config";

export const timestamp = z.iso.datetime({ offset: true });
export const slug = z.string().max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const tier = z.enum(["lab", "curator", "news"]);
export const topic = z.string().refine((value) => topics.some(({ id }) => id === value));
export const date = z.iso.date();
export const id = z.uuid();
const count = z.number().int().nonnegative();

export const storyRow = z.object({
  id, slug, headline: z.string(), short_summary: z.string(), why_it_matters: z.string().nullable(),
  topics: z.array(topic).max(3), tier, paywall: z.enum(["free", "metered", "paywalled", "unknown"]),
  read_minutes: z.number().int().positive(), coverage_count: z.number().int().positive(),
  verdict: z.enum(["read", "skim", "skip"]), tone: z.enum(["normal", "serious"]),
  published_at: timestamp.nullable(), public_at: timestamp.nullable(), canonical_url: z.string(),
  primary_source_id: id, enrichment_status: z.enum(["pending", "done", "fallback"]),
});
export const detailRow = storyRow.extend({
  deep_summary: z.string().nullable(), key_points: z.unknown(),
});

export const digestRow = z.object({
  digest_date: date, state: z.enum(["provisional", "final"]), story_ids: z.array(id).max(30),
  finalised_at: timestamp.nullable(),
});

export const recapRow = z.object({
  week_start: date, story_of_the_week_id: id.nullable(), top_story_ids: z.array(id).max(30),
  ignore_list: z.unknown(), intro_text: z.string(), public_at: timestamp.nullable(),
});

export const sourceRow = z.object({
  id, slug, name: z.string(), homepage_url: z.string(), tier, enabled: z.boolean(),
});

export const healthRow = z.object({
  enabled_feeds: count, healthy_feeds: count, unhealthy_feeds: count, unchecked_feeds: count,
  last_feed_success_at: timestamp.nullable(), last_fetch_at: timestamp.nullable(),
  last_digest_build_at: timestamp.nullable(),
});

export const storyColumns = Object.keys(storyRow.shape).join(",");
export type StoryRow = z.infer<typeof storyRow>;
export type SourceRow = z.infer<typeof sourceRow>;
