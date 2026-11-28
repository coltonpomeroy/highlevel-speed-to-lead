import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TAGS, handleGhlWebhook, processLead, type GhlWebhookEvent } from "../src/index.ts";
import { makeHarness, makeLead } from "../src/testing/index.ts";

const fx = (p: string): GhlWebhookEvent =>
  JSON.parse(readFileSync(new URL(`../../../fixtures/webhooks/${p}`, import.meta.url), "utf8"));
const opts = { requireUserId: true };

describe("handleGhlWebhook", () => {
  it("stamps the first response from an agent SMS", async () => {
    const h = makeHarness();
    const { contactId } = await processLead(h.deps, makeLead({ receivedAt: "2026-11-28T16:00:00.000Z" }));
    const evt = { ...fx("outbound-sms-agent.json"), contactId };
    const res = await handleGhlWebhook(h.deps, evt, opts);
    expect(res).toMatchObject({ handled: true, detail: "first response after 3 min" });
    expect(h.ghl.contacts.get(contactId)!.tags).toContain(TAGS.answered);
  });

  it("ignores an internal comment", async () => {
    const h = makeHarness();
    const { contactId } = await processLead(h.deps, makeLead());
    const res = await handleGhlWebhook(h.deps, { ...fx("outbound-internal-comment.json"), contactId }, opts);
    expect(res.handled).toBe(false);
    expect(h.ghl.contacts.get(contactId)!.tags).toContain(TAGS.waiting);
  });

  it("starts tracking when an untracked contact calls in", async () => {
    const h = makeHarness();
    const { contact } = await h.ghl.upsertContact({
      firstName: "Voice",
      lastName: "Mail",
      phone: "+14055550150",
    });
    const res = await handleGhlWebhook(h.deps, { ...fx("inbound-call.json"), contactId: contact.id }, opts);
    expect(res.handled).toBe(true);
    const c = h.ghl.contacts.get(contact.id)!;
    expect(c.tags).toEqual(expect.arrayContaining([TAGS.waiting, "lead-call"]));
    expect(h.ghl.field(contact.id, "inbound_at")).toBe("2026-11-28T16:30:00.000Z");
  });

  it("does not restart tracking for a contact that is already tracked", async () => {
    const h = makeHarness();
    const { contactId } = await processLead(h.deps, makeLead());
    const res = await handleGhlWebhook(h.deps, { ...fx("inbound-call.json"), contactId }, opts);
    expect(res).toMatchObject({ handled: false, detail: "contact already tracked" });
  });

  it("ignores unrelated events", async () => {
    const h = makeHarness();
    expect((await handleGhlWebhook(h.deps, { type: "ContactCreate" }, opts)).handled).toBe(false);
  });
});
