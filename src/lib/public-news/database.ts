import { z } from "zod";
import { readEnv } from "../env";

type Resource = "stories" | "digests" | "weekly_recaps"
  | "rpc/news_source_catalog" | "rpc/news_health" | "rpc/news_story_page" | "rpc/news_story_coverage";

function connection(): { origin: URL; headers: Record<string, string> } {
  const env = readEnv("database-read");
  const origin = new URL(env.NEXT_PUBLIC_SUPABASE_URL);
  if (origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash
    || (origin.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname))) {
    throw new Error("Invalid project API origin");
  }
  const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (key && /^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return { origin, headers: { apikey: key } };
  if (!env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY && key) {
    const [header, payload, signature, ...extra] = key.split(".");
    if (!extra.length && header && payload && signature
      && JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))?.role === "anon") {
      return { origin, headers: { apikey: key, Authorization: "Bearer " + key } };
    }
  }
  throw new Error("A public database key is required");
}

function failed(resource: Resource, category: string, details: { status?: number; code?: string } = {}): never {
  if (process.env.NODE_ENV === "development") {
    console.warn("[public-news]", { resource, category, ...details });
  }
  throw new Error("Public database read failed");
}

const fault = z.object({ code: z.string().regex(/^(?:PGRST[0-9]{3}|[0-9][A-Z0-9]{4})$/) });

export async function readRows<T>(resource: Resource, query: Record<string, string>, schema: z.ZodType<T>) {
  let config: ReturnType<typeof connection>;
  try {
    config = connection();
  } catch {
    failed(resource, "configuration");
  }
  const url = new URL("/rest/v1/" + resource, config.origin);
  url.search = new URLSearchParams(query).toString();
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: config.headers,
    });
  } catch {
    failed(resource, "network");
  }
  if (!response.ok) {
    const code = process.env.NODE_ENV === "development"
      ? fault.safeParse(await response.json().catch(() => null)).data?.code : undefined;
    if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
    const category = code === "42501" || response.status === 403 ? "permission"
      : response.status === 401 ? "authentication" : "database";
    failed(resource, category, { status: response.status, ...(code ? { code } : {}) });
  }
  const rows = z.array(schema).safeParse(await response.json().catch(() => null));
  return rows.success ? rows.data : failed(resource, "response");
}
