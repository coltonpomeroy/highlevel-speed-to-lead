import { describe, expect, it } from "vitest";
import { TAGS, processLead, recordFirstResponse, runEscalation } from "../src/index.ts";
import { makeHarness, makeLead } from "../src/testing/index.ts";

async function seed(h: ReturnType<typeof makeHarness>, receivedAt: Date, over = {}) {
  return processLead(h.deps, makeLead({ receivedAt: receivedAt.toISOString(), ...over }));
}

describe("escalation", () => {
  it("escalates only the stale unanswered lead", async () => {
    const h = makeHarness();
    const stale = await seed(h, new Date("2026-11-28T15:45:00.000Z"), { intent: "sell" });
    const fresh = await seed(h, new Date("2026-11-28T15:55:00.000Z"));
    const answered = await seed(h, new Date("2026-11-28T15:40:00.000Z"));
    await recordFirstResponse(h.deps, answered.contactId, new Date("2026-11-28T15:42:00.000Z"));

    const report = await runEscalation(h.deps);
    expect(report.escalated).toEqual([stale.contactId]);
    expect(h.ghl.tasks).toHaveLength(1);
    expect(h.ghl.tasks[0]).toMatchObject({ contactId: stale.contactId, assignedTo: "user_l1" });
    expect(h.ghl.tasks[0]!.title).toMatch(/^HIGH PRIORITY/);
    expect(h.ghl.contacts.get(stale.contactId)!.tags).toContain(TAGS.escalated);
    expect(h.ghl.contacts.get(fresh.contactId)!.tags).not.toContain(TAGS.escalated);
    expect(h.ghl.field(stale.contactId, "escalated_at")).toBe("2026-11-28T16:00:00.000Z");
  });

  it("does not create a second task on the next run", async () => {
    const h = makeHarness();
    await seed(h, new Date("2026-11-28T15:30:00.000Z"));
    await runEscalation(h.deps);
    const second = await runEscalation(h.deps);
    expect(second.escalated).toEqual([]);
    expect(h.ghl.tasks).toHaveLength(1);
  });

  it("respects a custom threshold", async () => {
    const h = makeHarness();
    h.deps.settings.escalationMinutes = 30;
    await seed(h, new Date("2026-11-28T15:45:00.000Z"));
    expect((await runEscalation(h.deps)).escalated).toHaveLength(0);
    h.clock.advanceMinutes(20);
    expect((await runEscalation(h.deps)).escalated).toHaveLength(1);
  });

  it("does nothing when escalation is switched off", async () => {
    const h = makeHarness();
    h.deps.settings.escalationEnabled = false;
    await seed(h, new Date("2026-11-28T15:00:00.000Z"));
    const r = await runEscalation(h.deps);
    expect(r.checked).toBe(0);
    expect(h.ghl.tasks).toHaveLength(0);
  });

  it("rolls the tag back when the task cannot be created, so the next run retries", async () => {
    const h = makeHarness();
    const lead = await seed(h, new Date("2026-11-28T15:30:00.000Z"));
    h.ghl.failNext("createTask");
    const first = await runEscalation(h.deps);
    expect(first.errors).toHaveLength(1);
    expect(h.ghl.contacts.get(lead.contactId)!.tags).not.toContain(TAGS.escalated);
    const retry = await runEscalation(h.deps);
    expect(retry.escalated).toEqual([lead.contactId]);
  });

  it("keeps going when one contact fails", async () => {
    const h = makeHarness();
    await seed(h, new Date("2026-11-28T15:30:00.000Z"));
    const second = await seed(h, new Date("2026-11-28T15:31:00.000Z"));
    h.ghl.failNext("addTags");
    const r = await runEscalation(h.deps);
    expect(r.errors).toHaveLength(1);
    expect(r.escalated).toEqual([second.contactId]);
  });

  it("pages through more than one page of waiting leads", async () => {
    const h = makeHarness();
    for (let i = 0; i < 120; i++) await seed(h, new Date("2026-11-28T15:30:00.000Z"));
    const r = await runEscalation(h.deps);
    expect(r.escalated).toHaveLength(120);
    expect(h.ghl.tasks).toHaveLength(120);
  });
});

describe("escalation with a lagging search index (confirmed live: search can be seconds behind)", () => {
  it("does not escalate a lead that was answered but still looks waiting in search results", async () => {
    const h = makeHarness();
    const lead = await seed(h, new Date("2026-11-28T15:30:00.000Z"));
    const stale = JSON.parse(JSON.stringify(h.ghl.contacts.get(lead.contactId)));
    await recordFirstResponse(h.deps, lead.contactId, new Date("2026-11-28T15:35:00.000Z"));
    h.ghl.searchContacts = async () => ({ contacts: [stale], total: 1 });
    const report = await runEscalation(h.deps);
    expect(report.escalated).toEqual([]);
    expect(h.ghl.tasks).toHaveLength(0);
  });

  it("does not escalate a lead whose clock restarted but whose search hit still shows the old time", async () => {
    const h = makeHarness();
    const lead = await seed(h, new Date("2026-11-28T15:00:00.000Z"));
    const stale = JSON.parse(JSON.stringify(h.ghl.contacts.get(lead.contactId)));
    await processLead(h.deps, makeLead({ receivedAt: "2026-11-28T15:59:00.000Z" }));
    await recordFirstResponse(h.deps, lead.contactId, new Date("2026-11-28T15:10:00.000Z"));
    await processLead(h.deps, makeLead({ receivedAt: "2026-11-28T15:59:30.000Z" }));
    h.ghl.searchContacts = async () => ({ contacts: [stale], total: 1 });
    expect((await runEscalation(h.deps)).escalated).toEqual([]);
  });
});
