import { loadEnvConfig } from "@next/env";
import type { ReservedSql } from "postgres";
import { readEnv } from "../src/lib/env";
import { createFeedFetcher, FeedError } from "../src/lib/ingest/fetch-feed";
import { parseFeed } from "../src/lib/ingest/parse-feed";
import { MIN_RELEVANCE, scoreRelevance } from "../src/lib/ingest/relevance";
import { sources } from "../src/lib/source-config";
import { runDatabaseTask } from "./database";

const jobName = "ingest:fetch";
const fetchFeed = createFeedFetcher();
type Source = (typeof sources)[number];
type SavedSource = {
  id: string;
  slug: string;
  enabled: boolean;
  feed_url: string | null;
  etag: string | null;
  last_modified: string | null;
};

type RunResult = {
  slug: string;
  status: "fetched" | "not_modified" | "failed" | "skipped";
  candidates: number;
  accepted: number;
  inserted: number;
  reason?: string;
  failures?: number;
};

async function inspectFeed(source: Source, userAgent: string, saved?: SavedSource) {
  if (!source.feedUrl) throw new FeedError("missing_feed");
  const response = await fetchFeed(source.feedUrl, userAgent, saved && {
    etag: saved.etag,
    lastModified: saved.last_modified,
  });
  if (response.xml === null) return { ...response, candidates: 0, items: [] };

  let entries: ReturnType<typeof parseFeed>;
  try {
    entries = parseFeed(response.xml, response.url);
  } catch {
    throw new FeedError("invalid_feed");
  }
  const unique = new Map<string, ReturnType<typeof parseFeed>[number] & { aiRelevance: number }>();
  for (const entry of entries) {
    const aiRelevance = scoreRelevance(entry.title, entry.description, source.tier);
    const prior = unique.get(entry.canonicalUrl);
    if (aiRelevance >= MIN_RELEVANCE && (!prior || aiRelevance > prior.aiRelevance)) {
      unique.set(entry.canonicalUrl, { ...entry, aiRelevance });
    }
  }
  return { ...response, candidates: entries.length, items: [...unique.values()] };
}

async function processSource(
  source: Source,
  userAgent: string,
  destination?: { sql: ReservedSql; saved: SavedSource },
): Promise<RunResult> {
  const empty = { slug: source.slug, candidates: 0, accepted: 0, inserted: 0 };
  let feed: Awaited<ReturnType<typeof inspectFeed>>;
  try {
    feed = await inspectFeed(source, userAgent, destination?.saved);
  } catch (error) {
    if (!(error instanceof FeedError)) throw error;
    let failures: number | undefined;
    if (destination) {
      const { sql, saved } = destination;
      const [updated] = await sql<{ consecutive_failures: number }[]>`
        update public.sources
          set last_fetched_at = now(), consecutive_failures = consecutive_failures + 1
          where id = ${saved.id} and enabled and feed_url = ${source.feedUrl}
        returning consecutive_failures
      `;
      failures = updated?.consecutive_failures;
    }
    return { ...empty, status: "failed", reason: error.message, ...(failures === undefined ? {} : { failures }) };
  }

  const status = feed.xml === null ? "not_modified" : "fetched";
  let inserted = 0;
  if (!destination && status === "fetched") {
    const ordered = [...feed.items].sort((a, b) => a.aiRelevance - b.aiRelevance);
    const positions = new Set([0, Math.floor(ordered.length / 2), ordered.length - 1]);
    const sample = [...positions].flatMap((position) => {
      const item = ordered.at(position);
      return item ? [{
        title: item.title.replace(/\p{Cf}/gu, ""),
        publishedAt: item.publishedAt,
        relevance: item.aiRelevance,
      }] : [];
    });
    console.log(`${source.slug}: ${feed.encoding} response. ${feed.items.length}/${feed.candidates} accepted. Sample ${JSON.stringify(sample)}`);
  }
  if (destination) {
    const { sql, saved } = destination;
    // Commit items, source health and validators together so a failed insert can be retried.
    const [result] = await sql<{ inserted: number; updated: number }[]>`
      with source_state as (
        update public.sources set
          last_fetched_at = now(), last_success_at = now(), consecutive_failures = 0,
          etag = ${feed.etag ?? (status === "not_modified" ? saved.etag : null)},
          last_modified = ${feed.lastModified ?? (status === "not_modified" ? saved.last_modified : null)}
        where id = ${saved.id} and enabled and feed_url = ${source.feedUrl}
        returning id
      ), added as (
        insert into public.raw_items
          (source_id, url, canonical_url, title, description, published_at, language, ai_relevance)
        select source_state.id, entry.url, entry."canonicalUrl", entry.title, entry.description,
          entry."publishedAt", entry.language, entry."aiRelevance"
        from source_state cross join jsonb_to_recordset(${sql.json(feed.items)}::jsonb) as entry(
          url text, "canonicalUrl" text, title text, description text, "publishedAt" timestamptz,
          language text, "aiRelevance" double precision
        )
        where true
        on conflict (source_id, canonical_url) do nothing
        returning id
      )
      select (select count(*)::int from added) as inserted,
        (select count(*)::int from source_state) as updated
    `;
    if (result.updated !== 1) return { ...empty, status: "skipped", reason: "source_changed" };
    inserted = result.inserted;
  }
  return { ...empty, status, candidates: feed.candidates, accepted: feed.items.length, inserted };
}

function report(result: RunResult) {
  const failures = result.failures === undefined ? "" : ` (${result.failures} consecutive failures)`;
  const health = (result.failures ?? 0) >= 5 ? " unhealthy" : "";
  const reason = result.reason ? " " + result.reason : "";
  console.log(`${result.slug}: ${result.status}${reason}${failures}${health}. ${result.accepted} accepted, ${result.inserted} inserted.`);
}

function summarize(results: RunResult[], disabled: string[]) {
  const successful = results.filter(({ status }) => status === "fetched" || status === "not_modified").length;
  const failed = results.filter(({ status }) => status === "failed").length;
  const skipped = results.length - successful - failed;
  const inserted = results.reduce((count, result) => count + result.inserted, 0);
  console.log(`${successful} successful, ${failed} failed, ${skipped} skipped, ${inserted} inserted.`);
  console.log("Disabled in configuration: " + (disabled.join(", ") || "none"));
  return { successful, failed, skipped, inserted, disabled, sources: results };
}

async function runLive(selected: Source[], userAgent: string, disabled: string[]) {
  await runDatabaseTask("Feed ingestion", async (pool) => {
    const sql = await pool.reserve();
    let locked = false;
    try {
      const [lock] = await sql<{ locked: boolean }[]>`select pg_try_advisory_lock(192191024, 2) as locked`;
      locked = lock.locked;
      if (!locked) {
        console.log("Another ingestion writer is running. No data changed.");
        return;
      }

      const [job] = await sql<{ id: string }[]>`
        insert into public.job_runs (job_name, status) values (${jobName}, 'running') returning id
      `;
      const results: RunResult[] = [];
      try {
        const savedSources = await sql<SavedSource[]>`
          select id, slug, enabled, feed_url, etag, last_modified from public.sources
          where slug in ${sql(selected.map(({ slug }) => slug))}
        `;
        const bySlug = new Map(savedSources.map((source) => [source.slug, source]));
        for (const source of selected) {
          const saved = bySlug.get(source.slug);
          const result: RunResult = saved && saved.enabled && saved.feed_url === source.feedUrl
            ? await processSource(source, userAgent, { sql, saved })
            : {
              slug: source.slug,
              status: "skipped",
              reason: saved && !saved.enabled ? "disabled_in_database" : "source_not_seeded_or_feed_changed",
              candidates: 0,
              accepted: 0,
              inserted: 0,
            };
          results.push(result);
          report(result);
        }
      } catch (error) {
        await sql`update public.job_runs set finished_at = now(), status = 'failed',
          stats = ${sql.json({ sources: results })}, error = 'ingestion_error' where id = ${job.id}`;
        throw error;
      }
      const stats = summarize(results, disabled);
      const status = !stats.successful ? "failed" : stats.failed || stats.skipped ? "partial" : "success";
      const error = status === "failed" ? "no_successful_feeds" : null;
      await sql`update public.job_runs set finished_at = now(), status = ${status},
        stats = ${sql.json(stats)}, error = ${error} where id = ${job.id}`;
      if (status === "failed") process.exitCode = 1;
    } finally {
      // The pool closes after the task. Release the lock on the same database session.
      try {
        if (locked) await sql`select pg_advisory_unlock(192191024, 2)`;
      } finally {
        sql.release();
      }
    }
  });
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const limit = args.find((arg) => arg.startsWith("--limit-sources="));
  if (args.some((arg) => arg !== "--dry-run" && arg !== limit)
    || new Set(args).size !== args.length
    || (limit && !/^--limit-sources=(?:[1-9]|1[0-9]|20)$/.test(limit))) {
    console.error("Usage: npm run ingest:fetch -- [--dry-run] [--limit-sources=1-20]");
    process.exitCode = 1;
    return;
  }
  loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
  let contact: string;
  try {
    contact = readEnv("feed").CONTACT_EMAIL;
  } catch {
    console.error("Set a valid CONTACT_EMAIL before fetching feeds.");
    process.exitCode = 1;
    return;
  }
  const userAgent = `AI News App feed reader/0.1 (contact: ${contact})`;
  const enabled = sources.filter(({ enabled }) => enabled);
  const selected = enabled.slice(0, limit ? Number(limit.split("=")[1]) : dryRun ? 3 : 20);
  const disabled = sources.filter(({ enabled }) => !enabled).map(({ slug }) => slug);
  if (!selected.length) {
    console.error("No enabled feeds to fetch.");
    process.exitCode = 1;
    return;
  }
  if (!dryRun) {
    await runLive(selected, userAgent, disabled);
    return;
  }
  console.log(`Dry run. Fetching ${selected.length} configured feeds. No database connection.`);
  const results: RunResult[] = [];
  for (const source of selected) {
    const result = await processSource(source, userAgent);
    results.push(result);
    report(result);
  }
  if (!summarize(results, disabled).successful) process.exitCode = 1;
}

void main().catch(() => {
  console.error("Feed ingestion stopped unexpectedly.");
  process.exitCode = 1;
});
