-- Only expose link metadata for released stories. Raw items and source tables stay private.
create function public.news_story_coverage(p_story_ids uuid[])
returns table (story_id uuid, slug text, name text, tier text, url text)
language sql stable security definer set search_path = '' as $$
  with publishers as (
    select distinct on (s.id, p.id) s.id as story_id, p.slug, p.name, p.tier,
      r.canonical_url as url, si.is_primary
    from public.stories s
    join public.story_items si on si.story_id = s.id
    join public.raw_items r on r.id = si.raw_item_id
    join public.sources p on p.id = r.source_id
    where cardinality(p_story_ids) between 1 and 30 and s.id = any(p_story_ids)
      and s.public_at <= now() and s.enrichment_status in ('done', 'fallback')
      and r.canonical_url ~* '^https?://[^/?#@[:space:]]+([/?#]|$)'
      and r.canonical_url !~ '[[:space:][:cntrl:]]'
      and strpos(r.canonical_url, chr(92)) = 0
    order by s.id, p.id, si.is_primary desc, r.published_at asc nulls last, r.id
  ), ranked as (
    select publishers.*, row_number() over (partition by publishers.story_id
      order by publishers.is_primary desc, publishers.slug) as rank
    from publishers
  )
  select ranked.story_id, ranked.slug, ranked.name, ranked.tier, ranked.url
  from ranked where ranked.rank <= 10 order by ranked.story_id, ranked.rank
$$;

revoke all on function public.news_story_coverage(uuid[]) from public;
grant execute on function public.news_story_coverage(uuid[]) to anon, authenticated;
