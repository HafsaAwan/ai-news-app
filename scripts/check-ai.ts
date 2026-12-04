import { loadEnvConfig } from "@next/env";
import { z } from "zod";
import { aiConfig } from "../src/lib/ai/config";
import { createProvider } from "../src/lib/ai/providers";
import { createQuota } from "./ai-quota";
import { runDatabaseTask } from "./database";

const args = process.argv.slice(2);
const probe = z.strictObject({ ok: z.literal(true) });
loadEnvConfig(process.cwd(), true, { info() {}, error() {} });

function main() {
  if (args.length && (args.length !== 1 || args[0] !== "--live")) {
    console.error("Usage: npm run check:ai -- [--live]");
    process.exitCode = 1;
    return;
  }
  let config;
  try {
    config = aiConfig(process.env);
  } catch {
    console.error("Invalid AI configuration. Check provider order, model IDs and numeric limits.");
    process.exitCode = 1;
    return;
  }
  console.log("Configured free providers: " + (config.providers.map(({ name }) => name).join(", ") || "none"));
  if (!args.length) {
    console.log("Configuration check only. Pass --live for one capped request per configured provider.");
    return;
  }
  if (!config.providers.length || !config.maxAttempts) {
    console.error("Enable a free provider and set a positive per-run attempt limit.");
    process.exitCode = 1;
    return;
  }
  void runDatabaseTask("AI connectivity", async (sql) => {
    const reserve = createQuota(sql, config);
    for (const configEntry of config.providers.slice(0, config.maxAttempts)) {
      const finish = await reserve(configEntry);
      if (!finish) {
        console.log(configEntry.name + ": skipped (quota or cooldown).");
        process.exitCode = 1;
        continue;
      }
      const result = await createProvider(configEntry).request({
        system: 'Return only the JSON object {"ok":true}.',
        data: "Connectivity check.",
      }, true);
      const success = result.ok && probe.safeParse(result.value).success;
      await finish(!success, !result.ok && result.reason === "rate_limit" ? result.delayMs ?? 1000 : 0);
      console.log(configEntry.name + ": " + (success ? "OK" : result.ok ? "invalid_output" : result.reason));
      if (!success) process.exitCode = 1;
    }
  });
}

main();
