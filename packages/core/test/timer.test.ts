import { describe, expect, it } from "vitest";
import { TAGS, classifyOutbound, minutesBetween, processLead, recordFirstResponse } from "../src/index.ts";
import { makeHarness, makeLead } from "../src/testing/index.ts";

describe("classifyOutbound", () => {
  const base = { type: "OutboundMessage", direction: "outbound", messageType: "SMS", userId: "u1" };
  it("counts a human SMS, email and call", () => {
    expect(classifyOutbound(base).counts).toBe(true);
    expect(classifyOutbound({ ...base, messageType: "Email" }).counts).toBe(true);
    expect(classifyOutbound({ ...base, messageType: "CALL", messageTypeString: "TYPE_CALL" }).counts).toBe(
      true,
    );
  });
  it("ignores internal comments", () => {
    expect(classifyOutbound({ ...base, messageType: "InternalComment" }).counts).toBe(false);
  });
  it("ignores messages without a user when userId is required", () => {
    const { userId: _u, ...noUser } = base;
    expect(classifyOutbound(noUser).counts).toBe(false);
    expect(classifyOutbound(noUser, { requireUserId: false }).counts).toBe(true);
  });
  it("ignores inbound and unknown types", () => {
    expect(classifyOutbound({ ...base, direction: "inbound" }).counts).toBe(false);
    expect(classifyOutbound({ ...base, messageType: "Activity" }).counts).toBe(false);
    expect(classifyOutbound({ ...base, type: "InboundMessage" }).counts).toBe(false);
  });
});

describe("recordFirstResponse", () => {
  it("computes minutes and swaps waiting for answered", async () => {
    const { deps, ghl, clock } = makeHarness();
    const { contactId } = await processLead(deps, makeLead({ receivedAt: "2026-11-28T16:00:00.000Z" }));
    clock.advanceMinutes(3.5);
    const res = await recordFirstResponse(deps, contactId, clock.now);
    expect(res).toEqual({ recorded: true, minutes: 3.5 });
    const c = ghl.contacts.get(contactId)!;
    expect(c.tags).toContain(TAGS.answered);
    expect(c.tags).not.toContain(TAGS.waiting);
    expect(ghl.field(contactId, "minutes_to_respond")).toBe(3.5);
    expect(ghl.field(contactId, "first_response_at")).toBe("2026-11-28T16:03:30.000Z");
  });

  it("ignores a second response", async () => {
    const { deps, ghl, clock } = makeHarness();
    const { contactId } = await processLead(deps, makeLead());
    clock.advanceMinutes(2);
    await recordFirstResponse(deps, contactId, clock.now);
    clock.advanceMinutes(30);
    const again = await recordFirstResponse(deps, contactId, clock.now);
    expect(again.recorded).toBe(false);
    expect(ghl.field(contactId, "minutes_to_respond")).toBe(2);
  });

  it("ignores contacts the service never tracked", async () => {
    const { deps, ghl } = makeHarness();
    const { contact } = await ghl.upsertContact({ email: "plain@example.com" });
    expect((await recordFirstResponse(deps, contact.id, new Date())).recorded).toBe(false);
  });

  it("never reports negative minutes", () => {
    expect(minutesBetween("2026-11-28T16:10:00.000Z", new Date("2026-11-28T16:00:00.000Z"))).toBe(0);
  });
});
