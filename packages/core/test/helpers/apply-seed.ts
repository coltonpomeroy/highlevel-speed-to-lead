import { buildDashboard, generateSeed, processLead, recordFirstResponse } from "../../src/index.ts";
import { makeHarness } from "../../src/testing/index.ts";

/** Loads the seed through the real pipeline, as the seed CLI does, and returns the live dashboard. */
export async function applySeedForTest(now: Date) {
  const h = makeHarness(now);
  for (const item of generateSeed({ now })) {
    const res = await processLead(h.deps, item.lead);
    if (item.respondedAfterMinutes !== null) {
      const at = new Date(new Date(item.lead.receivedAt).getTime() + item.respondedAfterMinutes * 60000);
      await recordFirstResponse(h.deps, res.contactId, at);
    }
  }
  const dashboard = await buildDashboard(h.deps, 14);
  return { dashboard, settings: h.deps.settings, rules: h.deps.rules, agents: h.deps.agents };
}
