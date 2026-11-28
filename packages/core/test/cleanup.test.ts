import { describe, expect, it } from "vitest";
import { GhlApiError, cleanupSampleData, isContactGone, processLead } from "../src/index.ts";
import { makeHarness, makeLead } from "../src/testing/index.ts";

async function setup() {
  const h = makeHarness();
  for (let i = 0; i < 5; i++) await processLead(h.deps, makeLead());
  const { contact } = await h.ghl.upsertContact({ email: "real.person@example.org" });
  await h.ghl.addTags(contact.id, ["customer"]);
  return { ...h, realId: contact.id };
}

describe("cleanupSampleData", () => {
  it("is a dry run by default and deletes nothing", async () => {
    const h = await setup();
    const report = await cleanupSampleData(h.ghl, "sample-data");
    expect(report).toMatchObject({ dryRun: true, found: 5, deleted: 0 });
    expect(h.ghl.contacts.size).toBe(6);
  });

  it("deletes only contacts carrying the sample tag", async () => {
    const h = await setup();
    const report = await cleanupSampleData(h.ghl, "sample-data", { dryRun: false });
    expect(report).toMatchObject({ found: 5, deleted: 5, skipped: 0, errors: [] });
    expect([...h.ghl.contacts.keys()]).toEqual([h.realId]);
  });

  it("re checks the tag on the contact before deleting", async () => {
    const h = await setup();
    const original = h.ghl.searchContacts.bind(h.ghl);
    // A stale search result that includes a contact which no longer has the tag.
    h.ghl.searchContacts = async (input) => {
      const res = await original(input);
      return {
        ...res,
        contacts: [...res.contacts, { id: h.realId, tags: ["sample-data"], customFields: [] }],
      };
    };
    const report = await cleanupSampleData(h.ghl, "sample-data", { dryRun: false });
    expect(report.skipped).toBe(1);
    expect(h.ghl.contacts.has(h.realId)).toBe(true);
  });

  it("handles more than one page", async () => {
    const h = makeHarness();
    for (let i = 0; i < 230; i++) await processLead(h.deps, makeLead());
    const report = await cleanupSampleData(h.ghl, "sample-data", { dryRun: false });
    expect(report.deleted).toBe(230);
    expect(h.ghl.contacts.size).toBe(0);
  });

  it("keeps going when one delete fails", async () => {
    const h = await setup();
    h.ghl.failNext("deleteContact");
    const report = await cleanupSampleData(h.ghl, "sample-data", { dryRun: false });
    expect(report.errors).toHaveLength(1);
    expect(report.deleted).toBe(4);
  });

  it("refuses an empty tag, which would match everything", async () => {
    const h = await setup();
    await expect(cleanupSampleData(h.ghl, " ", { dryRun: false })).rejects.toThrow(/tag is required/);
  });
});

describe("cleanup when search lags behind deletes (HighLevel answers a missing contact with a 400)", () => {
  it("counts an already deleted contact as skipped, not as an error", async () => {
    const h = await setup();
    const original = h.ghl.searchContacts.bind(h.ghl);
    h.ghl.searchContacts = async (input) => {
      const res = await original(input);
      return {
        ...res,
        contacts: [...res.contacts, { id: "ghost", tags: ["sample-data"], customFields: [] }],
      };
    };
    h.ghl.getContact = async (id: string) => {
      if (id === "ghost")
        throw new GhlApiError(400, "GET", "/contacts/ghost", '{"message":"Contact not found for id:ghost"}');
      return makeGetter(h)(id);
    };
    const report = await cleanupSampleData(h.ghl, "sample-data", { dryRun: false });
    expect(report.errors).toEqual([]);
    expect(report.skipped).toBe(1);
    expect(report.deleted).toBe(5);
  });

  it("recognizes not found errors", () => {
    expect(isContactGone(new GhlApiError(400, "GET", "/x", "Contact not found for id:1"))).toBe(true);
    expect(isContactGone(new GhlApiError(404, "GET", "/x", ""))).toBe(true);
    expect(isContactGone(new GhlApiError(500, "GET", "/x", "boom"))).toBe(false);
    expect(isContactGone(null)).toBe(false);
  });
});

function makeGetter(h: { ghl: { contacts: Map<string, import("../src/index.ts").GhlContact> } }) {
  return async (id: string) => {
    const c = h.ghl.contacts.get(id);
    if (!c) throw new Error("missing");
    return { ...c, tags: [...c.tags], customFields: [...c.customFields] };
  };
}
