import type { TransactionSql } from "postgres";
import weights from "../config/scoring.json";
import { MIN_RELEVANCE } from "../src/lib/ingest/relevance";
import { groupArticles, type Article, type StoryGroup } from "../src/lib/digest/group";
import { hackerNewsBoost } from "../src/lib/digest/hacker-news";
import { buildDigest, freshnessMs, londonDate, scoreGroup, type RankedStory } from "../src/lib/digest/rank";
import { runDatabaseTask } from "./database";
import { runEnrichment } from "./enrich-digest";

const jobName = "ingest";
const weekMs = 7 * 24 * 60 * 60 * 1000;

async function loadArticles(tx: TransactionSql, now: Date, limit: number) {
  const freshSince = new Date(+now - freshnessMs);
  const seenSince = new Date(+now - weekMs);
  return tx<Article[]>`
    select r.id, r.canonical_url as "canonicalUrl", r.title, r.description,
      r.published_at as "publishedAt", r.fetched_at as "fetchedAt", r.word_count as "wordCount",
      s.id as "sourceId", s.name as "sourceName", s.tier
    from public.raw_items r join public.sources s on s.id = r.source_id
    where r.ai_relevance >= ${MIN_RELEVANCE}
      and r.fetched_at <= ${now}
      and (r.published_at between ${freshSince} and ${now} or r.fetched_at >= ${seenSince})
    order by coalesce(r.published_at between ${freshSince} and ${now}, false) desc,
      r.published_at desc nulls last, r.fetched_at desc, r.id
    limit ${limit}
  `;
}

type ExistingMember = Article & { storyId: string; locked: boolean; hnPoints: number; isPrimary: boolean };

async function loadExisting(tx: TransactionSql, articles: Article[]) {
  if (!articles.length) return [];
  const ids = articles.map(({ id }) => id);
  const urls = [...new Set(articles.map(({ canonicalUrl }) => canonicalUrl))];
  const dates = articles.flatMap(({ publishedAt }) => publishedAt ? [+publishedAt] : []);
  const from = dates.length ? new Date(Math.min(...dates) - freshnessMs) : null;
  const to = dates.length ? new Date(Math.max(...dates) + freshnessMs) : null;
  const rows = await tx<ExistingMember[]>`
    with relevant as (
      select si.story_id from public.story_items si
      join public.raw_items r on r.id = si.raw_item_id
      where si.raw_item_id in ${tx(ids)} or r.canonical_url in ${tx(urls)}
        or r.published_at between ${from} and ${to}
    ), selected as (
      select st.id, st.hn_points,
        (st.public_at is not null or st.enrichment_status <> 'pending'
          or exists (select 1 from public.digests d where d.state = 'final' and st.id = any(d.story_ids))) as locked
      from public.stories st where st.id in (select story_id from relevant)
    )
    select r.id, r.canonical_url as "canonicalUrl", r.title, r.description,
      r.published_at as "publishedAt", r.fetched_at as "fetchedAt", r.word_count as "wordCount",
      s.id as "sourceId", s.name as "sourceName", s.tier, si.story_id as "storyId",
      si.is_primary as "isPrimary", st.locked, st.hn_points as "hnPoints"
    from selected st join public.story_items si on si.story_id = st.id
    join public.raw_items r on r.id = si.raw_item_id join public.sources s on s.id = r.source_id
    order by si.story_id, (si.raw_item_id = si.story_id) desc, si.is_primary desc, r.id
  `;
  const grouped = new Map<string, StoryGroup>();
  for (const row of rows) {
    const existing = grouped.get(row.storyId);
    if (existing) existing.articles.push(row);
    else grouped.set(row.storyId, {
      id: row.storyId, anchor: row, articles: [row], existing: true, locked: row.locked, hnPoints: row.hnPoints,
    });
  }
  return [...grouped.values()];
}

async function addSignals(candidates: RankedStory[], now: Date) {
  const shortlist = candidates.filter(({ fresh, verdict }) => fresh && verdict !== "skip")
    .sort((a, b) => b.preliminary - a.preliminary || a.group.id.localeCompare(b.group.id))
    .slice(0, weights.hackerNews.maxLookups);
  const boosts = new Map<string, number>();
  let unavailable = 0;
  for (const candidate of shortlist) {
    const boost = await hackerNewsBoost(candidate.primary.canonicalUrl);
    if (boost === null) unavailable++;
    else boosts.set(candidate.group.id, boost);
  }
  return {
    ranked: candidates.map((candidate) => scoreGroup(
      candidate.group, now, boosts.get(candidate.group.id) ?? candidate.hnPoints,
    )),
    lookups: shortlist.length,
    unavailable,
  };
}

async function saveStories(tx: TransactionSql, candidates: RankedStory[]) {
  if (!candidates.length) return;
  const stories = candidates.map(({ group, primary, coverage, paywall, verdict, hnPoints, topics, preliminary, score }) => ({
    id: group.id,
    canonical_url: primary.canonicalUrl,
    primary_source_id: primary.sourceId,
    title: primary.title,
    description: primary.description,
    topics,
    tier: primary.tier,
    coverage,
    paywall,
    read_minutes: Math.max(1, Math.ceil((primary.wordCount ?? 400) / 200)),
    verdict,
    preliminary,
    score,
    hn_points: hnPoints,
    published_at: primary.publishedAt?.toISOString() ?? null,
    first_seen_at: group.anchor.fetchedAt.toISOString(),
  }));
  await tx`
    insert into public.stories as story
      (id, slug, canonical_url, primary_source_id, headline, original_title, short_summary, topics,
       tier, coverage_count, paywall, read_minutes, verdict, preliminary_score, score, hn_points,
       published_at, first_seen_at)
    select id, 'story-' || id::text, canonical_url, primary_source_id, title, title, description, topics,
      tier, coverage, paywall, read_minutes, verdict, preliminary, score, hn_points, published_at, first_seen_at
    from jsonb_to_recordset(${tx.json(stories)}::jsonb) as entry(
      id uuid, canonical_url text, primary_source_id uuid, title text, description text,
      topics text[], tier text, coverage integer, paywall text, read_minutes integer, verdict text,
      preliminary double precision, score double precision, hn_points integer, published_at timestamptz,
      first_seen_at timestamptz
    )
    where true
    on conflict (id) do update set canonical_url = excluded.canonical_url,
      primary_source_id = excluded.primary_source_id, headline = excluded.headline,
      original_title = excluded.original_title, short_summary = excluded.short_summary,
      topics = excluded.topics, tier = excluded.tier, coverage_count = excluded.coverage_count,
      paywall = excluded.paywall, read_minutes = excluded.read_minutes, verdict = excluded.verdict,
      preliminary_score = excluded.preliminary_score, score = excluded.score, hn_points = excluded.hn_points,
      published_at = excluded.published_at
    where story.public_at is null and story.enrichment_status = 'pending'
  `;

  const links = candidates.flatMap(({ group, primary }) => group.articles.map(({ id }) => ({
    story_id: group.id, raw_item_id: id, is_primary: id === primary.id,
  })));
  const primaries = links.filter(({ is_primary }) => is_primary);
  await tx`
    update public.story_items si set is_primary = false
    from jsonb_to_recordset(${tx.json(primaries)}::jsonb) as chosen(story_id uuid, raw_item_id uuid)
    join public.stories st on st.id = chosen.story_id
    where si.story_id = chosen.story_id and si.is_primary and si.raw_item_id <> chosen.raw_item_id
      and st.public_at is null and st.enrichment_status = 'pending'
  `;
  await tx`
    insert into public.story_items as link (story_id, raw_item_id, is_primary)
    select entry.story_id, entry.raw_item_id, entry.is_primary
    from jsonb_to_recordset(${tx.json(links)}::jsonb) as entry(story_id uuid, raw_item_id uuid, is_primary boolean)
    join public.stories st on st.id = entry.story_id
    where st.public_at is null and st.enrichment_status = 'pending'
    on conflict (raw_item_id) do update set is_primary = excluded.is_primary
    where link.story_id = excluded.story_id and link.is_primary is distinct from excluded.is_primary
  `;
}

async function saveDigest(tx: TransactionSql, day: string, ids: string[]) {
  const updated = await tx`
    insert into public.digests as digest (digest_date, story_ids, state)
    values (${day}, array(select value::uuid from jsonb_array_elements_text(${tx.json(ids)}::jsonb)
      with ordinality as ordered(value, ordinal) order by ordinal), 'provisional')
    on conflict (digest_date) do update set story_ids = excluded.story_ids
    where digest.state = 'provisional' and digest.story_ids is distinct from excluded.story_ids
      and not exists (
        select 1 from public.stories st where st.id = any(digest.story_ids)
          and (st.public_at is not null or st.enrichment_status <> 'pending')
      )
    returning id
  `;
  return updated.length > 0;
}

function review(digest: RankedStory[]) {
  for (const [index, story] of digest.slice(0, 10).entries()) {
    const { primary } = story;
    const metadata = {
      title: primary.title.replace(/[\p{Cc}\p{Cf}]/gu, ""),
      publishedAt: primary.publishedAt?.toISOString() ?? null,
      primarySource: primary.sourceName,
      sources: [...new Set(story.group.articles.map(({ sourceName }) => sourceName))],
      coverage: story.coverage,
      preliminary: story.preliminary,
      score: story.score,
      verdict: story.verdict,
      topics: story.topics,
      descriptionChars: primary.description.trim().length,
    };
    console.log((index + 1) + ". " + JSON.stringify(metadata));
  }
}

async function buildRun(tx: TransactionSql, now: Date, limit: number, dryRun: boolean) {
  const day = londonDate(now);
  const articles = await loadArticles(tx, now, limit);
  const existing = await loadExisting(tx, articles);
  const { groups, decisions } = groupArticles(articles, existing);
  const candidates = groups.map((group) => scoreGroup(group, now));
  const signals = dryRun ? { ranked: candidates, lookups: 0, unavailable: 0 } : await addSignals(candidates, now);
  const digest = buildDigest(signals.ranked);
  const stats = {
    date: day, input: articles.length, groups: groups.length, newStories: groups.filter(({ existing }) => !existing).length,
    staleOrUndated: signals.ranked.filter(({ fresh }) => !fresh).length,
    skipped: signals.ranked.filter(({ fresh, verdict }) => fresh && verdict === "skip").length,
    digestStories: digest.length, hnLookups: signals.lookups, hnUnavailable: signals.unavailable,
    grouping: decisions,
  };
  if (dryRun) return { stats, digest, changed: null };
  await saveStories(tx, signals.ranked);
  const changed = await saveDigest(tx, day, digest.map(({ group }) => group.id));
  return { stats, digest, changed };
}

function report({ stats, digest, changed }: Awaited<ReturnType<typeof buildRun>>) {
  if (changed !== null) console.log(changed ? "Provisional digest saved." : "Digest unchanged or protected.");
  console.log(`${stats.date} London. ${stats.input} raw items, ${stats.groups} stories (${stats.newStories} new), ${stats.staleOrUndated} stale, future or undated, ${stats.digestStories} digest candidates.`);
  if (stats.hnUnavailable) console.log(`Hacker News unavailable for ${stats.hnUnavailable} lookups. Kept prior boosts.`);
  review(digest);
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const limitArg = args.find((arg) => arg.startsWith("--limit="));
const limit = limitArg ? Number(limitArg.slice("--limit=".length)) : 200;
if (args.includes("--enrich")) {
  void runEnrichment(args).catch(() => {
    console.error("AI enrichment stopped unexpectedly.");
    process.exitCode = 1;
  });
} else if (args.some((arg) => arg !== "--dry-run" && arg !== limitArg)
  || new Set(args).size !== args.length || !Number.isInteger(limit) || limit < 1 || limit > 500) {
  console.error("Usage: npm run ingest -- [--dry-run] [--limit=1-500]");
  process.exitCode = 1;
} else {
  void runDatabaseTask("Digest ingestion", async (sql) => {
    const now = new Date();
    if (dryRun) {
      console.log("Dry run. Reading stored articles. No writes or Hacker News requests.");
      const preview = await sql.begin("isolation level repeatable read read only", (tx) => buildRun(tx, now, limit, true));
      report(preview);
      return;
    }
    try {
      const result = await sql.begin(async (tx) => {
        const [lock] = await tx<{ locked: boolean }[]>`select pg_try_advisory_xact_lock(192191024, 2) as locked`;
        if (!lock.locked) {
          console.log("Another ingestion writer is running. No data changed.");
          return;
        }
        const result = await buildRun(tx, now, limit, false);
        await tx`insert into public.job_runs (job_name, started_at, finished_at, status, stats)
          values (${jobName}, ${now}, greatest(${now}::timestamptz, clock_timestamp()), 'success', ${tx.json(result.stats)})`;
        return result;
      });
      if (result) report(result);
    } catch (error) {
      await sql`insert into public.job_runs (job_name, started_at, finished_at, status, error)
        values (${jobName}, ${now}, greatest(${now}::timestamptz, clock_timestamp()), 'failed', 'digest_ingestion_error')`;
      throw error;
    }
  });
}
