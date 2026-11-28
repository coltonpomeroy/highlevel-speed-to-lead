import type { GhlApi } from "./ghl/api.ts";

export interface CleanupReport {
  tag: string;
  dryRun: boolean;
  found: number;
  deleted: number;
  /** Contacts the search returned that do not actually carry the tag. Never deleted. */
  skipped: number;
  errors: { contactId: string; message: string }[];
}

const PAGE_LIMIT = 100;
const MAX_PAGES = 50;

/**
 * Deletes contacts that carry the sample tag, and only those. Each contact is re read and must still
 * carry the tag right before it is deleted. Ids are collected first so deleting does not shift the
 * search cursor. A dry run lists without deleting.
 */
export async function cleanupSampleData(
  ghl: Pick<GhlApi, "searchContacts" | "getContact" | "deleteContact">,
  tag: string,
  options: { dryRun?: boolean } = {},
): Promise<CleanupReport> {
  const dryRun = options.dryRun ?? true;
  const report: CleanupReport = { tag, dryRun, found: 0, deleted: 0, skipped: 0, errors: [] };
  if (!tag.trim()) throw new Error("A sample tag is required for cleanup.");

  const ids = new Set<string>();
  let cursor: (string | number)[] | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await ghl.searchContacts({
      filters: [{ field: "tags", operator: "eq", value: tag }],
      pageLimit: PAGE_LIMIT,
      searchAfter: cursor,
    });
    for (const c of res.contacts) ids.add(c.id);
    if (!res.nextCursor) break;
    cursor = res.nextCursor;
  }
  report.found = ids.size;
  if (dryRun) return report;

  for (const id of ids) {
    try {
      const contact = await ghl.getContact(id);
      if (!contact.tags.includes(tag)) {
        report.skipped++;
        continue;
      }
      await ghl.deleteContact(id);
      report.deleted++;
    } catch (err) {
      report.errors.push({ contactId: id, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return report;
}
