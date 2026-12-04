# AI News App

A calm daily deck of AI news. The public API reads released content. It never writes data or calls an AI provider.

## Local setup

Run `npm ci` and `npm run dev`. The homepage and local checks work without database credentials. To use the API with a development database, set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in `.env.local`. A legacy `NEXT_PUBLIC_SUPABASE_ANON_KEY` can replace the publishable key. Set `SITE_URL` to your app's public origin for stable links. Local requests use their own origin when it is blank.

The API requires the reviewed M5 migration `0003_public_read_api.sql`. Apply it only to an approved database. It adds read grants and projections. It creates no news records and releases no content.

### Preview the deck locally

Start the development server with `npm run dev` and open `http://localhost:3000/?preview=deck` (use the port printed by Next.js if it differs). This development-only view has 30 fictional stories and shows the first 10 by default in one scrollable feed. Use **Preferences** to change the count or **Reset Preview Progress** to clear seen stories and bonus rounds while keeping saves, mutes and your preferred count. The preview uses separate browser storage and makes no public API requests. The regular homepage uses the public digest and shows a pending state until the day's news is released.

For browser checks, install Chromium with `npx playwright install chromium`, then run `npm run test:e2e`. Stop any development server you started for a manual preview with Ctrl+C when finished.

Optional migration `0004_public_story_coverage.sql` supplies secondary publisher links to the feed. Until it is approved and applied, the feed can show the primary publisher and coverage count. After approval and application, run this read-only query in a disposable environment with an existing released story with coverage and an existing unpublished story. Only the released ID should return rows. The zero UUID should return none.

```sql
begin read only;
set local role anon;
select * from public.news_story_coverage(array[
  '<released-story-uuid>'::uuid,
  '<unpublished-story-uuid>'::uuid,
  '00000000-0000-0000-0000-000000000000'::uuid
]);
rollback;
```

Use the HTTPS project API origin from Supabase, such as `https://PROJECT_REF.supabase.co`. Restart the dev server after editing `.env.local`. A publishable key can also be read from the legacy anon variable for compatibility. In development the server terminal reports a safe failure category for API reads. Public clients receive a generic error.

## Public API

All routes support cross-origin GET and OPTIONS without cookies or credentials. JSON responses include a UTC `generated_at` timestamp. Errors use `{"error":{"code":"invalid_query"},"generated_at":"2026-12-04T12:00:00.000Z"}`. Invalid queries or cursors return 400, missing stories or recaps return 404, and unavailable database reads return 503. Errors and pending digests are uncached. Released content can be cached by a shared cache for one minute. Status can be cached for 30 seconds.

| Route | Parameters and behaviour |
| --- | --- |
| `GET /api/v1/digest` | `date` is a London date in `YYYY-MM-DD`, default today. `size` is 1 to 30, default 10. Returns stories in published digest order. With no released digest, returns 200 and an empty `pending` response. |
| `GET /api/v1/stories` | Optional `topic` from [topics.json](config/topics.json), `tier` (`lab`, `curator`, or `news`), `source` (primary publisher slug), and `q` (1 to 80 characters, a case-insensitive substring of headline or summary). `limit` is 1 to 30, default 20. Pass the opaque `next_cursor` as `cursor` with the same filters for the next page. Sort order is release time and then story ID, both descending. |
| `GET /api/v1/stories/[slug]` | The slug identifies a released story. Details include `deep_summary` and `key_points` when available. Fallback stories use the same release rules. |
| `GET /api/v1/sources` | No parameters. Lists approved publisher metadata, including whether each feed is enabled. |
| `GET /api/v1/recap` | Optional `week`, a Monday London date in `YYYY-MM-DD`. Defaults to the latest released recap. Only released story references are included. |
| `GET /api/v1/status` | No parameters. Returns aggregate feed health and recent successful job times. |
| `GET /feed.xml` | No parameters. Returns RSS 2.0 for up to ten released stories from today's final London digest. An empty day returns a valid channel with no items. Each item uses a stable UUID GUID and links to the original publisher. |

Unknown or repeated parameters return 400. Future dates are rejected. This API exposes no draft digest membership, private feed settings, job errors or AI usage.

### Example responses

These examples illustrate the contract.

**Digest**

```json
{"digest_date":"2026-12-04","state":"pending","story_ids":[],"stories":[],"generated_at":"2026-12-04T12:00:00.000Z"}
```

A final digest uses `state: "final"` and includes story cards and their IDs in the same order. Multi-source cards can include `coverage`, an array of secondary publisher slugs, names, tiers and original URLs.

**Story listing**

```json
{"stories":[],"next_cursor":null,"generated_at":"2026-12-04T12:00:00.000Z"}
```

**Story detail**

```json
{
  "story": {
    "id":"00000000-0000-4000-8000-000000000010",
    "slug":"robotics-research",
    "headline":"A new robotics project",
    "short_summary":"Source excerpt: The researchers published their results.",
    "summary_kind":"source_excerpt",
    "why_it_matters":null,
    "topics":["research"],
    "tier":"news",
    "verdict":"skim",
    "tone":"normal",
    "paywall":"unknown",
    "read_minutes":2,
    "coverage_count":1,
    "published_at":"2026-12-04T09:00:00Z",
    "canonical_url":"https://journal.example.org/robotics",
    "source_url":"https://journal.example.org/robotics",
    "story_url":"https://news.example.org/story/robotics-research",
    "primary_source":{"slug":"example-journal","name":"Example Journal","homepage_url":"https://journal.example.org/","tier":"news","enabled":true},
    "deep_summary":null,
    "key_points":null
  },
  "generated_at":"2026-12-04T12:00:00.000Z"
}
```

Story cards in lists and digests omit `deep_summary` and `key_points`. The summary kind is `enriched`, `source_excerpt`, or `unavailable`. `story_url` is the app link reserved for the story page. `source_url` works as the link to the publisher.

**Sources**

```json
{"sources":[{"slug":"example-journal","name":"Example Journal","homepage_url":"https://journal.example.org/","tier":"news","enabled":true}],"generated_at":"2026-12-04T12:00:00.000Z"}
```

**Recap**

```json
{"recap":{"week_start":"2026-11-30","intro_text":"A week in robotics.","story_of_the_week":null,"top_stories":[],"ignore_list":[]},"generated_at":"2026-12-04T12:00:00.000Z"}
```

When present, the story of the week and top stories use the story-card shape. Ignore entries contain only a released `story_id` and `reason`.

**Status**

```json
{"status":{"enabled_feeds":9,"healthy_feeds":8,"unhealthy_feeds":1,"unchecked_feeds":0,"last_feed_success_at":"2026-12-04T10:00:00Z","last_fetch_at":"2026-12-04T10:00:00Z","last_digest_build_at":"2026-12-04T10:05:00Z"},"generated_at":"2026-12-04T12:00:00.000Z"}
```

An enabled feed is unhealthy after five consecutive failures. A feed with no successful check yet is unchecked until it reaches that threshold.

**RSS item**

```xml
<item>
  <title>A new robotics project</title>
  <link>https://journal.example.org/robotics</link>
  <guid isPermaLink="false">urn:uuid:00000000-0000-4000-8000-000000000010</guid>
  <description>Source excerpt: The researchers published their results.</description>
  <source url="https://journal.example.org/">Example Journal</source>
  <pubDate>Fri, 04 Dec 2026 09:00:00 GMT</pubDate>
</item>
```

Run `npm run check` for lint, strict TypeScript, mocked tests and a production build.
