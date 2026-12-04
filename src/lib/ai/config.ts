import { z } from "zod";

const name = z.enum(["gemini", "groq", "openrouter"]);
export type ProviderName = z.infer<typeof name>;
export type ProviderConfig = { name: ProviderName; key: string; model: string };
type Env = Readonly<Record<string, string | undefined>>;

function integer(value: string | undefined, fallback: number, max: number) {
  if (!value?.trim()) return fallback;
  return z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(0).max(max)).parse(value);
}

export function aiConfig(env: Env) {
  const order = z.array(name).parse((env.AI_PROVIDER_ORDER?.trim() || "gemini,groq,openrouter")
    .split(",").map((value) => value.trim()));
  if (new Set(order).size !== order.length) throw new Error("Duplicate AI provider");
  const providers = order.flatMap((provider): ProviderConfig[] => {
    const prefix = provider.toUpperCase();
    const key = env[prefix + "_API_KEY"]?.trim();
    const model = env[prefix + "_MODEL"]?.trim();
    if (!key || !model) return [];
    if (!/^[a-zA-Z0-9._:/-]{1,100}$/.test(model)
      || (provider === "gemini" && !/^[a-zA-Z0-9._-]+$/.test(model))
      || (provider === "openrouter" && !model.endsWith(":free"))) throw new Error("Invalid AI model setting");
    return [{ name: provider, key, model }];
  });
  return {
    providers: env.AI_FREE_TIER_CONFIRMED === "true" ? providers : [],
    daily: {
      gemini: integer(env.AI_DAILY_CAP_GEMINI, 5, 1000),
      groq: integer(env.AI_DAILY_CAP_GROQ, 20, 1000),
      openrouter: integer(env.AI_DAILY_CAP_OPENROUTER, 10, 50),
    },
    total: integer(env.AI_DAILY_CAP_TOTAL, 25, 3000),
    maxStories: integer(env.AI_MAX_NEW_ENRICHMENTS_PER_RUN, 10, 50),
    maxAttempts: integer(env.AI_MAX_ATTEMPTS_PER_RUN, 15, 100),
    spacing: {
      gemini: integer(env.AI_MIN_INTERVAL_MS_GEMINI, 13000, 60000),
      groq: integer(env.AI_MIN_INTERVAL_MS_GROQ, 3000, 60000),
      openrouter: integer(env.AI_MIN_INTERVAL_MS_OPENROUTER, 3500, 60000),
    },
  };
}

export type AiConfig = ReturnType<typeof aiConfig>;
