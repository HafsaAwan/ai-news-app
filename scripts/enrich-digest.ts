import { loadEnvConfig } from "@next/env";
import type { ReservedSql } from "postgres";
import { aiConfig } from "../src/lib/ai/config";
import { enrichmentPrompt, fallbackSummary, prepareEvidence, privateProvisional, shouldEnrich, validateEnrichment, type SourceEvidence } from "../src/lib/ai/evidence";
import { createFallback } from "../src/lib/ai/fallback";
import { createProvider } from "../src/lib/ai/providers";
import { parseStoryId, parseStoryPair, selectStoryPair } from "../src/lib/ai/selection";
import { assignTopics, diversify, fallbackImportance, finishScore, londonDate, type Verdict } from "../src/lib/digest/rank";
import { createQuota } from "./ai-quota";
import { runDatabaseTask } from "./database";

type Story = {
  id: string; status: string; hash: string | null; publicAt: Date | null;
  preliminary: number; digestState: string;
  tier: "lab" | "curator" | "news"; coverage: number; slot: number; topics: string[];
};

const jobName = "ingest:enrich";

async function readCandidates(sql: ReservedSql, day: string) {
  const stories = await sql<Story[]>`
    select s.id, s.enrichment_status as status, s.enrichment_evidence_hash as hash,
      s.public_at as "publicAt", s.preliminary_score as preliminary,
      d.state as "digestState",
      s.tier, s.coverage_count as coverage, item.slot::int as slot, s.topics
    from public.digests d
    cross join lateral unnest(d.story_ids) with ordinality as item(id, slot)
    join public.stories s on s.id = item.id
    where d.digest_date = ${day} and d.state = 'provisional'
      and not exists (select 1 from public.digests f where f.state = 'final' and s.id = any(f.story_ids))
    order by s.preliminary_score desc, s.id limit 30
  `;
  if (!stories.length || stories.some(({ digestState, publicAt }) => !privateProvisional(digestState, publicAt))) return [];
  const evidence = await sql<(SourceEvidence & { storyId: string })[]>`
    select selected.id as "storyId", item.title, item.source, item.description
    from (select id from public.stories where id in ${sql(stories.map(({ id }) => id))}) selected
    cross join lateral (
      select r.title, s.name as source, r.description, li.is_primary, r.id
      from public.story_items li join public.raw_items r on r.id = li.raw_item_id
      join public.sources s on s.id = r.source_id
      where li.story_id = selected.id order by li.is_primary desc, r.id limit 5
    ) item
    order by selected.id, item.is_primary desc, item.id
  `;
  const byStory = new Map<string, SourceEvidence[]>();
  for (const row of evidence) {
    const list = byStory.get(row.storyId) ?? [];
    list.push({ title: row.title, source: row.source, description: row.description });
    byStory.set(row.storyId, list);
  }
  return stories.flatMap((story) => {
    const rows = byStory.get(story.id);
    return rows?.length ? [{ story, rows, evidence: prepareEvidence(rows) }] : [];
  });
}

function eligible(candidates: Awaited<ReturnType<typeof readCandidates>>, retryFallback = false) {
  return candidates.filter(({ story, evidence }) => shouldEnrich(
    story.status, story.hash, evidence.hash, retryFallback,
  ));
}

async function reorderProvisional(sql: ReservedSql, day: string) {
  const rows = await sql<{ id: string; rankScore: number; topics: string[]; verdict: Verdict }[]>`
    select s.id, s.score as "rankScore", s.topics, s.verdict
    from public.digests d
    cross join lateral unnest(d.story_ids) with ordinality as item(id, slot)
    join public.stories s on s.id = item.id
    where d.digest_date = ${day} and d.state = 'provisional'
    order by (s.verdict = 'skip'), s.score desc, item.slot
  `;
  if (!rows.length) return;
  const strong = diversify(rows.filter(({ verdict }) => verdict !== "skip"));
  const ids = [...strong, ...rows.filter(({ verdict }) => verdict === "skip")].map(({ id }) => id);
  await sql`
    with ranked as (
      select array(select value::uuid from jsonb_array_elements_text(${sql.json(ids)}::jsonb)
        with ordinality as ordered(value, ordinal) order by ordinal) as ids
    )
    update public.digests d set story_ids = ranked.ids from ranked
    where d.digest_date = ${day} and d.state = 'provisional'
      and d.story_ids is distinct from ranked.ids
      and not exists (
        select 1 from public.stories s where s.id = any(d.story_ids) and s.public_at is not null
      )
  `;
}

export async function runEnrichment(args: string[]) {
  const dry = args.includes("--dry-run");
  const limitArg = args.find((arg) => arg.startsWith("--limit="));
  const dateArg = args.find((arg) => arg.startsWith("--date="));
  const idsArg = args.find((arg) => arg.startsWith("--story-ids="));
  const ids = idsArg ? parseStoryPair(idsArg.slice("--story-ids=".length)) : null;
  const idArg = args.find((arg) => arg.startsWith("--story-id="));
  const id = idArg ? parseStoryId(idArg.slice("--story-id=".length)) : null;
  const retryFallback = args.includes("--retry-fallback");
  const limit = limitArg ? Number(limitArg.slice(8)) : 50;
  const today = londonDate(new Date());
  const day = dateArg?.slice(7) ?? today;
  if (args.some((arg) => !["--enrich", "--dry-run", "--retry-fallback", limitArg, dateArg, idsArg, idArg].includes(arg))
    || (idsArg && (!ids || limitArg))
    || (idArg && (!id || idsArg || limitArg)) || (retryFallback && !id)
    || new Set(args).size !== args.length || !Number.isInteger(limit) || limit < 1 || limit > 50
    || !/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(day).toJSON()?.slice(0, 10) !== day || day > today) {
    console.error("Usage: npm run ingest -- --enrich [--dry-run] [--limit=1-50 | --story-ids=UUID,UUID | --story-id=UUID [--retry-fallback]] [--date=YYYY-MM-DD]");
    process.exitCode = 1;
    return;
  }
  loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
  let config;
  try {
    config = aiConfig(dry ? {} : process.env);
  } catch {
    console.error("Invalid AI configuration. Check provider order, model IDs and numeric limits.");
    process.exitCode = 1;
    return;
  }
  const max = Math.min(limit, config.maxStories);
  await runDatabaseTask("AI enrichment", async (pool) => {
    const sql = await pool.reserve();
    let locked = false;
    try {
      if (!dry) {
        const [lock] = await sql<{ locked: boolean }[]>`select pg_try_advisory_lock(192191024, 2) as locked`;
        locked = lock.locked;
        if (!locked) {
          console.log("Another ingestion writer is running. No data changed.");
          return;
        }
      }
      const candidates = await readCandidates(sql, day);
      const pending = eligible(candidates, retryFallback);
      const pair = ids ? selectStoryPair(candidates, ids) : null;
      const single = id ? candidates.find(({ story }) => story.id === id) : undefined;
      const explicit = single ? [single] : pair;
      if ((ids || id) && !explicit) {
        console.error("Selected stories must belong to the private provisional digest and have source records.");
        process.exitCode = 1;
        return;
      }
      const selected = explicit ? eligible([...explicit], retryFallback)
        : limitArg ? eligible(candidates.slice(0, max)) : pending.slice(0, max);
      if (dry || explicit) {
        for (const { story, rows, evidence } of explicit ?? selected) {
          const status = !pending.some((candidate) => candidate.story.id === story.id) ? "reused"
            : evidence.enough ? "eligible" : "insufficient_evidence";
          console.log(JSON.stringify({
            id: story.id, slot: story.slot, title: rows[0].title.replace(/[\p{Cc}\p{Cf}]/gu, ""),
            topics: story.topics, descriptionChars: rows.map(({ description }) => description.trim().length),
            usableDescriptionChars: evidence.evidence.map(({ description }) => description.length), status,
          }));
        }
      }
      if (!dry && explicit && (selected.length > config.maxStories || selected.some(({ evidence }) => !evidence.enough))) {
        console.error("The selection exceeds the story cap or contains insufficient evidence. No stories changed.");
        process.exitCode = 1;
        return;
      }
      if (!dry && explicit && selected.length && (!config.providers.length || !config.maxAttempts)) {
        console.error("Enable a free provider and set a positive attempt cap. No stories changed.");
        process.exitCode = 1;
        return;
      }
      const enough = selected.filter(({ evidence }) => evidence.enough).length;
      const reused = explicit ? explicit.length - selected.length : candidates.length - pending.length;
      console.log(`${day} London. ${selected.length} selected, ${enough} with usable descriptions, ${reused} reused.`);
      if (dry || !selected.length) {
        if (!dry && explicit) console.log(`${reused} reused. 0 provider attempts.`);
        return;
      }
      const quota = createQuota(pool, config);
      let attempts = 0;
      let done = 0;
      let fallback = 0;
      const run = createFallback(config.providers.map((provider) => createProvider(provider)), async (provider) => {
        const reservation = await quota(provider);
        if (reservation) attempts++;
        return reservation;
      }, config.maxAttempts, undefined, ({ provider, reason, status, detail }) => {
        const context = detail ? ` [${detail.field}: ${detail.rule}]` : "";
        console.log(`AI ${provider}: ${reason}${status ? ` (HTTP ${status})` : ""}${context}.`);
      });
      try {
        for (const { story, rows, evidence } of selected) {
          const primary = rows[0];
          const allowDeep = story.slot <= 10 && evidence.deep;
          const result = evidence.enough
            ? await run(enrichmentPrompt(evidence, allowDeep), (value, rejected) =>
              validateEnrichment(value, evidence, allowDeep, rejected))
            : null;
          const { title, description } = primary;
          const fallbackTopics = assignTopics(title, description, rows.slice(1));
          const importance = result?.importance ?? fallbackImportance(story.tier, story.coverage, description);
          const { score, verdict } = finishScore(story.preliminary, importance, story.tier);
          const updated = await sql`
            update public.stories set headline = original_title,
              short_summary = ${result?.short_summary ?? fallbackSummary(description)},
              why_it_matters = ${result?.why_it_matters ?? null},
              deep_summary = ${result?.deep_summary ?? null},
              key_points = ${result?.key_points ? sql.json(result.key_points) : null},
              importance = ${result?.importance ?? null},
              topics = array(select jsonb_array_elements_text(${sql.json(result?.topics.length ? result.topics : fallbackTopics)}::jsonb)),
              tone = ${result?.tone ?? evidence.tone}, verdict = ${verdict}, score = ${score},
              enrichment_status = ${result ? "done" : "fallback"},
              enriched_at = now(), enrichment_evidence_hash = ${evidence.hash}
            where id = ${story.id} and public_at is null
              and exists (select 1 from public.digests d where d.digest_date = ${day}
                and d.state = 'provisional' and ${story.id} = any(d.story_ids))
              and not exists (select 1 from public.digests d where d.state = 'final' and ${story.id} = any(d.story_ids))
            returning id
          `;
          if (updated.length) {
            if (result) done++;
            else fallback++;
          }
        }
        await reorderProvisional(sql, day);
        await sql`insert into public.job_runs (job_name, finished_at, status, stats)
          values (${jobName}, now(), 'success', ${sql.json({ day, done, fallback, attempts, reused })})`;
      } catch (error) {
        await sql`insert into public.job_runs (job_name, finished_at, status, error, stats)
          values (${jobName}, now(), 'failed', 'enrichment_error', ${sql.json({ day, done, fallback, attempts, reused })})`;
        throw error;
      }
      console.log(`${done} enriched, ${fallback} fallback, ${attempts} provider attempts. Digest remains provisional.`);
    } finally {
      try {
        if (locked) await sql`select pg_advisory_unlock(192191024, 2)`;
      } finally {
        sql.release();
      }
    }
  }, dry ? 1 : 2);
}
