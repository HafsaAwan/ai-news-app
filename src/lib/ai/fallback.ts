import { setTimeout as sleep } from "node:timers/promises";
import type { ProviderConfig } from "./config";
import type { Failure, Prompt, Provider } from "./providers";

type FinishReservation = (failed: boolean, cooldownMs: number) => Promise<void>;

export type Reservation = (provider: ProviderConfig) => Promise<FinishReservation | null>;
export type ValidationFailure = "schema_validation" | "evidence_validation";
export type ValidationDetail = { field: string; rule: string };
type Diagnostic = {
  provider: ProviderConfig["name"];
  reason: Failure | "quota_or_cooldown" | "attempt_cap" | "retry_limit" | "retry_deferred";
  status?: number;
  detail?: ValidationDetail;
};

export function createFallback(
  providers: Provider[], reserve: Reservation, maxAttempts: number,
  wait: (ms: number) => Promise<unknown> = sleep,
  report: (event: Diagnostic) => void = () => {},
) {
  let attempts = 0;
  const blocked = new Set<string>();
  return async function run<T>(prompt: Prompt, validate: (
    value: unknown, rejected: (reason: ValidationFailure, detail?: ValidationDetail) => void,
  ) => T | null) {
    for (const provider of providers) {
      const name = provider.config.name;
      if (blocked.has(provider.config.name)) continue;
      for (let retry = 0; retry < 2; retry++) {
        if (attempts >= maxAttempts) {
          report({ provider: name, reason: "attempt_cap" });
          return null;
        }
        attempts++;
        const finish = await reserve(provider.config);
        if (!finish) {
          attempts--;
          report({ provider: name, reason: "quota_or_cooldown" });
          break;
        }
        const result = await provider.request(prompt).catch(() => ({ ok: false as const, reason: "unavailable" as const }));
        const validation: { reason: Failure; detail?: ValidationDetail } = { reason: "invalid_output" };
        const output = result.ok ? validate(result.value, (reason, detail) => {
          validation.reason = reason;
          validation.detail = detail;
        }) : null;
        const failure: Failure | null = output !== null ? null : result.ok ? validation.reason : result.reason;
        const backoff = 500 * 2 ** retry;
        const delay = Math.max(backoff, "delayMs" in result ? result.delayMs ?? 0 : 0);
        const cooldown = failure === "rate_limit" ? Math.max(delay, 1000) : 0;
        await finish(failure !== null, cooldown);
        if (output !== null) return output;
        if (failure) report({
          provider: name, reason: failure, status: "status" in result ? result.status : undefined,
          detail: validation.detail,
        });
        if (retry === 1) report({ provider: name, reason: "retry_limit" });
        if (delay > 15000) report({ provider: name, reason: "retry_deferred" });
        if (failure === "rejected" || delay > 15000 || (failure === "rate_limit" && retry === 1)) {
          blocked.add(provider.config.name);
          break;
        }
        if (retry === 0 && attempts < maxAttempts) await wait(delay);
      }
    }
    return null;
  };
}
