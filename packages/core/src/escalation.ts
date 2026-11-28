import type { CoreDeps } from "./context.ts";
import { buildFieldValues, readField } from "./fields.ts";
import type { GhlContact } from "./ghl/api.ts";
import { minutesBetween } from "./timer.ts";
import { TAGS } from "./types.ts";

export interface EscalationReport {
  checked: number;
  escalated: string[];
  skipped: number;
  errors: { contactId: string; message: string }[];
}

const MAX_PAGES = 10;
const PAGE_LIMIT = 100;

/**
 * Finds leads still tagged as waiting past the threshold. For each, it tags the contact first (so
 * a crash cannot create duplicate tasks), then creates a high priority task for the assigned user.
 * HighLevel tasks have no priority field, so the title carries it.
 */
export async function runEscalation(deps: CoreDeps): Promise<EscalationReport> {
  const report: EscalationReport = { checked: 0, escalated: [], skipped: 0, errors: [] };
  if (!deps.settings.escalationEnabled) return report;
  const now = deps.now();
  const map = await deps.ghl.getFieldMap();

  let cursor: (string | number)[] | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await deps.ghl.searchContacts({
      filters: [{ field: "tags", operator: "eq", value: TAGS.waiting }],
      pageLimit: PAGE_LIMIT,
      searchAfter: cursor,
    });
    for (const found of res.contacts) {
      report.checked++;
      try {
        // Search results lag behind writes by several seconds (confirmed live), so a stale hit can
        // still say "waiting" for a lead that was just answered. Use the hit only to rule leads out,
        // then confirm on the contact itself before creating a task.
        const quick = readField(found, map, "inbound_at") ?? found.dateAdded;
        if (quick && minutesBetween(quick, now) < deps.settings.escalationMinutes) {
          report.skipped++;
          continue;
        }
        const contact: GhlContact = await deps.ghl.getContact(found.id);
        if (!contact.tags.includes(TAGS.waiting) || contact.tags.includes(TAGS.escalated)) {
          report.skipped++;
          continue;
        }
        const inbound = readField(contact, map, "inbound_at") ?? contact.dateAdded;
        if (!inbound) {
          report.skipped++;
          continue;
        }
        const waited = minutesBetween(inbound, now);
        if (waited < deps.settings.escalationMinutes) {
          report.skipped++;
          continue;
        }
        await deps.ghl.addTags(contact.id, [TAGS.escalated]);
        try {
          await deps.ghl.createTask(contact.id, {
            title: `HIGH PRIORITY, speed to lead: respond now (${Math.round(waited)} min waiting)`,
            body: `Nobody has responded to this lead in ${Math.round(waited)} minutes. The target is ${deps.settings.escalationMinutes}. Call or text now.`,
            dueDate: now.toISOString(),
            assignedTo: contact.assignedTo ?? undefined,
          });
        } catch (err) {
          await deps.ghl.removeTags(contact.id, [TAGS.escalated]).catch(() => undefined);
          throw err;
        }
        await deps.ghl.updateContact(contact.id, {
          customFields: buildFieldValues(map, { escalated_at: now.toISOString() }),
        });
        report.escalated.push(contact.id);
      } catch (err) {
        report.errors.push({
          contactId: found.id,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (!res.nextCursor) break;
    cursor = res.nextCursor;
  }
  deps.log?.("escalation_run", { checked: report.checked, escalated: report.escalated.length });
  return report;
}
