import { z } from "zod";
import type { ProviderConfig } from "./config";

export type Failure = "rate_limit" | "unavailable" | "rejected" | "invalid_output"
  | "invalid_json" | "response_shape" | "output_truncated" | "schema_validation" | "evidence_validation" | "timeout";
export type ProviderResult = { ok: true; value: unknown }
  | { ok: false; reason: Failure; delayMs?: number; status?: number };
export type Prompt = { system: string; data: string };
export type Provider = {
  config: ProviderConfig;
  request: (prompt: Prompt, small?: boolean) => Promise<ProviderResult>;
};

const gemini = z.object({ candidates: z.array(z.object({
  finishReason: z.string(), content: z.object({ parts: z.array(z.object({
    text: z.string().optional(), thought: z.boolean().optional(),
  })) }),
})).min(1) });
const chat = z.object({ choices: z.array(z.object({
  finish_reason: z.string(), message: z.object({ content: z.string().nullable() }),
})).min(1) });
const jsonError = z.object({ error: z.object({ code: z.literal("json_validate_failed") }) });

async function readJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("Missing response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65536) {
        await reader.cancel();
        throw new Error("Large response");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function retryDelay(header: string | null, now = Date.now()) {
  if (!header) return undefined;
  const delay = /^\d+(\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  return Number.isFinite(delay) ? Math.max(0, Math.min(86_400_000, Math.ceil(delay))) : undefined;
}

export function createProvider(config: ProviderConfig, fetcher: typeof fetch = fetch): Provider {
  const google = config.name === "gemini";
  const router = config.name === "openrouter";
  const url = google
    ? "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(config.model) + ":generateContent"
    : router ? "https://openrouter.ai/api/v1/chat/completions" : "https://api.groq.com/openai/v1/chat/completions";
  return {
    config,
    async request(prompt, small = false) {
      const maxTokens = small ? 256 : 1800;
      const body = google ? {
        systemInstruction: { parts: [{ text: prompt.system }] },
        contents: [{ role: "user", parts: [{ text: prompt.data }] }],
        generationConfig: { responseMimeType: "application/json", maxOutputTokens: maxTokens, temperature: 0 },
      } : {
        model: config.model,
        messages: [{ role: "system", content: prompt.system }, { role: "user", content: prompt.data }],
        max_completion_tokens: maxTokens,
        response_format: { type: "json_object" },
        temperature: 0,
        ...(router ? { provider: { allow_fallbacks: false, require_parameters: true, data_collection: "deny",
          max_price: { prompt: 0, completion: 0 } } } : {}),
      };
      let response: Response;
      const signal = AbortSignal.timeout(15000);
      try {
        response = await fetcher(url, {
          method: "POST", redirect: "error", signal,
          headers: { "Content-Type": "application/json", ...(google
            ? { "x-goog-api-key": config.key } : { Authorization: "Bearer " + config.key }) },
          body: JSON.stringify(body),
        });
      } catch {
        return { ok: false, reason: signal.aborted ? "timeout" : "unavailable" };
      }
      if (!response.ok) {
        const invalidJson = config.name === "groq" && response.status === 400
          && jsonError.safeParse(await readJson(response).catch(() => null)).success;
        if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
        const reason = invalidJson ? "invalid_json"
          : response.status === 429 ? "rate_limit" : response.status >= 500 ? "unavailable" : "rejected";
        return { ok: false, reason, status: response.status, delayMs: retryDelay(response.headers.get("retry-after")) };
      }
      let payload: unknown;
      try {
        payload = await readJson(response);
      } catch (error) {
        return { ok: false, reason: signal.aborted ? "timeout" : error instanceof SyntaxError ? "invalid_json" : "unavailable" };
      }
      let content: string | null;
      if (google) {
        const parsed = gemini.safeParse(payload);
        if (!parsed.success) return { ok: false, reason: "response_shape" };
        const { finishReason, content: { parts } } = parsed.data.candidates[0];
        if (finishReason !== "STOP") return { ok: false, reason: finishReason === "MAX_TOKENS" ? "output_truncated" : "response_shape" };
        content = parts.filter(({ thought }) => !thought).map((part) => part.text ?? "").join("");
      } else {
        const parsed = chat.safeParse(payload);
        if (!parsed.success) return { ok: false, reason: "response_shape" };
        const choice = parsed.data.choices[0];
        if (choice.finish_reason !== "stop") {
          return { ok: false, reason: choice.finish_reason === "length" ? "output_truncated" : "response_shape" };
        }
        content = choice.message.content;
      }
      try {
        return { ok: true, value: JSON.parse(content ?? "") };
      } catch {
        return { ok: false, reason: "invalid_json" };
      }
    },
  };
}
