import type { Sql } from "postgres";
import { setTimeout as sleep } from "node:timers/promises";
import type { AiConfig } from "../src/lib/ai/config";
import type { Reservation } from "../src/lib/ai/fallback";

type Claim = { day: string; total: number; provider: number; wait: number };

export function createQuota(sql: Sql, config: AiConfig): Reservation {
  return async (provider) => {
    // Pacing waits happen outside the transaction so other providers can reserve.
    for (let pass = 0; pass < 2; pass++) {
      const claim = await sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(192191024, 3)`;
        const [usage] = await tx<Claim[]>`
          with instant as (select clock_timestamp() as current_time_at)
          select (current_time_at at time zone 'Europe/London')::date::text as day,
            coalesce(sum(calls) filter (where usage_date = (current_time_at at time zone 'Europe/London')::date), 0)::int as total,
            coalesce(sum(calls) filter (where provider = ${provider.name}
              and usage_date = (current_time_at at time zone 'Europe/London')::date), 0)::int as provider,
            greatest(0, ceil(extract(epoch from (greatest(
              max(last_reserved_at) filter (where provider = ${provider.name})
                + (${config.spacing[provider.name]}::int * interval '1 millisecond'),
              max(retry_not_before) filter (where provider = ${provider.name})
            ) - current_time_at)) * 1000))::int as wait
          from instant left join public.ai_usage
            on usage_date >= (current_time_at at time zone 'Europe/London')::date - 1
          group by current_time_at
        `;
        if (usage.total >= config.total || usage.provider >= config.daily[provider.name]) return null;
        if (usage.wait > 0) return { day: null, delay: usage.wait };
        await tx`
          insert into public.ai_usage as usage
            (usage_date, provider, model, calls, reserved_calls, last_reserved_at)
          values (${usage.day}, ${provider.name}, ${provider.model}, 1, 1, clock_timestamp())
          on conflict (usage_date, provider, model) do update set
            calls = usage.calls + 1, reserved_calls = usage.reserved_calls + 1,
            last_reserved_at = excluded.last_reserved_at
        `;
        return { day: usage.day, delay: 0 };
      });
      if (!claim || claim.delay > 15000) return null;
      if (claim.day !== null) {
        const { day } = claim;
        return async (failed, cooldownMs) => {
          await sql`
            update public.ai_usage set reserved_calls = greatest(0, reserved_calls - 1),
              failures = failures + ${Number(failed)}::int,
              retry_not_before = case when ${cooldownMs}::int > 0 then
                greatest(retry_not_before, clock_timestamp() + (${cooldownMs}::int * interval '1 millisecond'))
                else retry_not_before end
            where usage_date = ${day} and provider = ${provider.name} and model = ${provider.model}
          `;
        };
      }
      if (pass === 0) await sleep(claim.delay);
    }
    return null;
  };
}
