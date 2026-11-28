/**
 * Seed CLI. Dry run by default. Nothing is written to HighLevel without --apply, and --apply
 * refuses to run unless GHL_ALLOWED_LOCATION_IDS names the demo location.
 *
 *   npm run seed                      print the plan
 *   npm run seed -- --generate        write fixtures/seed-leads.json
 *   npm run seed -- --ensure-fields   create the STL custom fields (needs env, see docs/setup.md)
 *   npm run seed -- --apply           load the fictional leads
 *   npm run seed -- --cleanup         list contacts tagged sample-data (dry run)
 *   npm run seed -- --cleanup --yes   delete them
 */
import { writeFileSync } from "node:fs";
import {
  GhlClient,
  MemoryRotationStore,
  RoundRobin,
  loadGhlConfig,
  type Agent,
  type CoreDeps,
  type RoutingRule,
  cleanupSampleData,
  DEFAULT_SETTINGS,
} from "@sooner/core";
import agents from "../../../config/agents.json" with { type: "json" };
import rules from "../../../config/routing-rules.json" with { type: "json" };
import { applySeed } from "./apply.ts";
import { generateSeed, summarize } from "./seed-data.ts";

const args = new Set(process.argv.slice(2));
const countArg = process.argv.find((a) => a.startsWith("--count="));
const count = countArg ? Number(countArg.split("=")[1]) : 100;
const now = new Date();
const seed = generateSeed({ count, now });

console.log("Fictional sample data for Red River Sample Realty. Nothing here is a real person.");
console.log(summarize(seed, DEFAULT_SETTINGS.escalationMinutes, now));

if (args.has("--generate")) {
  writeFileSync(
    new URL("../../../fixtures/seed-leads.json", import.meta.url),
    JSON.stringify(seed, null, 2) + "\n",
  );
  console.log("Wrote fixtures/seed-leads.json");
}

if (args.has("--ensure-fields") || args.has("--apply") || args.has("--cleanup")) {
  try {
    process.loadEnvFile?.();
  } catch {
    // no .env file, rely on the real environment
  }
  const config = loadGhlConfig(process.env);
  if (config.allowedLocationIds.length === 0) {
    console.error("Refusing to write: set GHL_ALLOWED_LOCATION_IDS to the demo location id.");
    process.exit(1);
  }
  const client = new GhlClient(config);
  const verbose = args.has("--verbose");
  /** With --verbose, prints one line per HighLevel call (name, milliseconds, failures). Never prints credentials. */
  const traced = verbose
    ? new Proxy(client, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);
          if (typeof value !== "function") return value;
          return async (...a: unknown[]) => {
            const t0 = Date.now();
            try {
              const out = await value.apply(target, a);
              console.log(`${new Date().toISOString()} ${String(prop)} ok ${Date.now() - t0}ms`);
              return out;
            } catch (err) {
              console.log(
                `${new Date().toISOString()} ${String(prop)} FAIL ${Date.now() - t0}ms ${err instanceof Error ? err.message : err}`,
              );
              throw err;
            }
          };
        },
      })
    : client;
  if (args.has("--ensure-fields")) {
    const created = await client.ensureCustomFields();
    console.log(
      created.length ? `Created fields: ${created.join(", ")}` : "All STL custom fields already exist.",
    );
  }
  if (args.has("--cleanup")) {
    const report = await cleanupSampleData(traced, config.sampleTag, { dryRun: !args.has("--yes") });
    console.log(report);
    if (report.dryRun)
      console.log(
        `Dry run. Add --yes to delete these ${report.found} contacts tagged "${config.sampleTag}".`,
      );
  }
  if (args.has("--apply")) {
    const deps: CoreDeps = {
      ghl: traced,
      settings: DEFAULT_SETTINGS,
      rules: rules as RoutingRule[],
      agents: agents as Agent[],
      rotation: new RoundRobin(new MemoryRotationStore()),
      now: () => new Date(),
      sampleTag: config.sampleTag,
    };
    console.log(await applySeed(deps, seed));
  }
} else if (!args.has("--generate")) {
  console.log("Dry run. Use --generate, --ensure-fields, --apply or --cleanup.");
}
