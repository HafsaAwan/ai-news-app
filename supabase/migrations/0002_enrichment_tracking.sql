-- Fingerprints let the job reuse successful results without keeping source text here.
alter table public.stories add column enrichment_evidence_hash text;
-- Usage and pacing are private under the existing grants and RLS.
alter table public.ai_usage add column last_reserved_at timestamptz;
alter table public.ai_usage add column retry_not_before timestamptz;
