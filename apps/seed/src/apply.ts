import { processLead, recordFirstResponse, runEscalation, type CoreDeps } from "@sooner/core";
import type { SeedLead } from "./seed-data.ts";

export interface ApplyReport {
  created: number;
  answered: number;
  waiting: number;
  escalated: number;
  errors: string[];
}

/**
 * Loads fictional leads through the same pipeline the service uses, then backdates the responses.
 * The caller supplies deps already bound to the demo location (the guard lives in the client).
 */
export async function applySeed(deps: CoreDeps, seed: SeedLead[]): Promise<ApplyReport> {
  const report: ApplyReport = { created: 0, answered: 0, waiting: 0, escalated: 0, errors: [] };
  for (const item of seed) {
    try {
      const res = await processLead(deps, item.lead);
      if (res.outcome === "repeat") continue;
      report.created++;
      if (item.respondedAfterMinutes === null) {
        report.waiting++;
        continue;
      }
      const at = new Date(new Date(item.lead.receivedAt).getTime() + item.respondedAfterMinutes * 60000);
      const r = await recordFirstResponse(deps, res.contactId, at);
      if (r.recorded) report.answered++;
    } catch (err) {
      report.errors.push(`${item.lead.sourceId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const esc = await runEscalation(deps);
  report.escalated = esc.escalated.length;
  return report;
}
