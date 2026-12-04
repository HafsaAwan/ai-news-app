-- Publication fields for the anonymous read path. Existing RLS still applies.
grant select (public_at, enrichment_status) on public.stories to anon, authenticated;
grant select (public_at) on public.weekly_recaps to anon, authenticated;

-- Only these columns leave the private source table.
create function public.news_source_catalog()
returns table (id uuid, slug text, name text, homepage_url text, tier text, enabled boolean)
language sql stable security definer set search_path = '' as $$
  select s.id, s.slug, s.name, s.homepage_url, s.tier, s.enabled
  from public.sources s order by s.slug
$$;

-- Aggregate health without returning individual operations, errors or usage.
create function public.news_health()
returns table (enabled_feeds integer, healthy_feeds integer, unhealthy_feeds integer,
  unchecked_feeds integer, last_feed_success_at timestamptz, last_fetch_at timestamptz,
  last_digest_build_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select count(*)::integer,
    count(*) filter (where consecutive_failures < 5 and last_success_at is not null)::integer,
    count(*) filter (where consecutive_failures >= 5)::integer,
    count(*) filter (where consecutive_failures < 5 and last_success_at is null)::integer,
    max(last_success_at),
    (select max(finished_at) from public.job_runs
      where job_name = 'ingest:fetch' and status in ('success', 'partial')),
    (select max(finished_at) from public.job_runs where job_name = 'ingest' and status = 'success')
  from public.sources where enabled
$$;

create function public.news_story_page(
  p_topic text default null, p_tier text default null, p_source uuid default null,
  p_q text default null, p_before_at timestamptz default null,
  p_before_id uuid default null, p_limit integer default 21
)
returns table (id uuid, slug text, headline text, short_summary text, why_it_matters text,
  topics text[], tier text, paywall text, read_minutes integer, coverage_count integer,
  verdict text, tone text, published_at timestamptz, public_at timestamptz, canonical_url text,
  primary_source_id uuid, enrichment_status text)
language sql stable security invoker set search_path = '' as $$
  select s.id, s.slug, s.headline, s.short_summary, s.why_it_matters, s.topics, s.tier,
    s.paywall, s.read_minutes, s.coverage_count, s.verdict, s.tone, s.published_at,
    s.public_at, s.canonical_url, s.primary_source_id, s.enrichment_status
  from public.stories s
  where s.public_at <= now() and s.enrichment_status in ('done', 'fallback')
    and (p_topic is null or s.topics @> array[p_topic])
    and (p_tier is null or s.tier = p_tier)
    and (p_source is null or s.primary_source_id = p_source)
    and (p_q is null or strpos(lower(s.headline || ' ' || s.short_summary), lower(left(p_q, 80))) > 0)
    and (p_before_at is null or (s.public_at, s.id) < (p_before_at, p_before_id))
  order by s.public_at desc, s.id desc
  limit least(31, greatest(1, coalesce(p_limit, 21)))
$$;

revoke all on function public.news_source_catalog(), public.news_health(),
  public.news_story_page(text, text, uuid, text, timestamptz, uuid, integer) from public;
grant execute on function public.news_source_catalog(), public.news_health(),
  public.news_story_page(text, text, uuid, text, timestamptz, uuid, integer) to anon, authenticated;

create index stories_public_page on public.stories (public_at desc, id desc)
where public_at is not null and enrichment_status in ('done', 'fallback');
