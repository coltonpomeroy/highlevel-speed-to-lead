import { describe, expect, it } from "vitest";
import { TAGS, processLead, recordFirstResponse } from "../src/index.ts";
import { makeHarness, makeLead } from "../src/testing/index.ts";

describe("processLead", () => {
  it("creates, routes, assigns and starts the clock", async () => {
    const { deps, ghl } = makeHarness();
    const res = await processLead(deps, makeLead({ intent: "buy", channel: "portal", postalCode: "73116" }));
    expect(res).toMatchObject({
      outcome: "assigned",
      agentId: "x1",
      team: "Luxury",
      ruleId: "lux",
      isNewContact: true,
    });
    const c = ghl.contacts.get(res.contactId)!;
    expect(c.assignedTo).toBe("user_x1");
    expect(c.tags).toEqual(
      expect.arrayContaining([TAGS.waiting, "lead-portal", "intent-buy", "sample-data"]),
    );
    expect(ghl.field(c.id, "inbound_at")).toBe("2026-11-28T16:00:00.000Z");
    expect(ghl.field(c.id, "agent_id")).toBe("x1");
    expect(ghl.field(c.id, "routing_rule")).toBe("lux");
  });

  it("rotates agents inside a team", async () => {
    const { deps } = makeHarness();
    const ids: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++)
      ids.push((await processLead(deps, makeLead({ intent: "buy", channel: "portal" }))).agentId);
    expect(ids).toEqual(["a1", "a2", "a1", "a2"]);
  });

  it("falls back across all agents when nothing matches", async () => {
    const { deps } = makeHarness();
    const res = await processLead(deps, makeLead({ intent: "invest" }));
    expect(res.usedFallback).toBe(true);
    expect(res.outcome).toBe("assigned");
  });

  it("keeps the original clock and agent on a repeat inquiry while waiting", async () => {
    const { deps, ghl, clock } = makeHarness();
    const lead = makeLead({ intent: "sell" });
    const first = await processLead(deps, lead);
    clock.advanceMinutes(3);
    const again = await processLead(deps, { ...lead, receivedAt: "2026-11-28T16:03:00.000Z" });
    expect(again.outcome).toBe("repeat");
    expect(again.contactId).toBe(first.contactId);
    expect(ghl.field(first.contactId, "inbound_at")).toBe("2026-11-28T16:00:00.000Z");
    expect(ghl.contacts.get(first.contactId)!.tags).toContain(TAGS.repeat);
  });

  it("starts a new cycle for a returning contact who was already answered", async () => {
    const { deps, ghl, clock } = makeHarness();
    const lead = makeLead({ intent: "sell" });
    const first = await processLead(deps, lead);
    clock.advanceMinutes(2);
    await recordFirstResponse(deps, first.contactId, clock.now);
    clock.advanceMinutes(60 * 24);
    const second = await processLead(deps, { ...lead, receivedAt: clock.now.toISOString() });
    expect(second.outcome).toBe("assigned");
    const c = ghl.contacts.get(first.contactId)!;
    expect(c.tags).toContain(TAGS.waiting);
    expect(c.tags).not.toContain(TAGS.answered);
    expect(ghl.field(c.id, "first_response_at")).toBe("");
    expect(ghl.field(c.id, "inbound_at")).toBe(clock.now.toISOString());
  });

  it("marks a lead unassigned when there are no active agents", async () => {
    const { deps, ghl } = makeHarness(undefined, { agents: [] });
    const res = await processLead(deps, makeLead());
    expect(res.outcome).toBe("unassigned");
    expect(ghl.contacts.get(res.contactId)!.tags).toContain(TAGS.unassigned);
    expect(ghl.contacts.get(res.contactId)!.assignedTo).toBeNull();
  });

  it("still tracks the lead when the agent has no HighLevel user id yet", async () => {
    const { deps, ghl } = makeHarness();
    const res = await processLead(deps, makeLead({ intent: "sell" }));
    expect(res.agentId).toBe("l1");
    const noUsers = makeHarness(undefined, { agents: deps.agents.map((a) => ({ ...a, userId: null })) });
    const r2 = await processLead(noUsers.deps, makeLead({ intent: "sell" }));
    expect(noUsers.ghl.contacts.get(r2.contactId)!.assignedTo).toBeNull();
    expect(noUsers.ghl.field(r2.contactId, "agent_id")).toBe("l1");
    expect(ghl.contacts.size).toBe(1);
  });

  it("never sends tags on the upsert call, which would overwrite existing tags", async () => {
    const { deps, ghl } = makeHarness();
    await processLead(deps, makeLead());
    expect(ghl.calls.slice(0, 1)).toEqual(["upsertContact"]);
    expect(ghl.calls).toContain("addTags");
  });
});

describe("assignment and clearing (shapes confirmed against a live sandbox)", () => {
  it("assigns in its own call after the custom fields", async () => {
    const { deps, ghl } = makeHarness();
    ghl.validUserIds = new Set(["user_l1"]);
    const res = await processLead(deps, makeLead({ intent: "sell" }));
    expect(res.assignedTo).toBe("user_l1");
    expect(ghl.calls.filter((c) => c === "updateContact")).toHaveLength(2);
    expect(ghl.contacts.get(res.contactId)!.assignedTo).toBe("user_l1");
  });

  it("keeps tracking the lead when HighLevel rejects the user id", async () => {
    const { deps, ghl } = makeHarness();
    ghl.validUserIds = new Set(["someone_else"]);
    const res = await processLead(deps, makeLead({ intent: "sell" }));
    expect(res.outcome).toBe("assigned");
    expect(res.assignedTo).toBeUndefined();
    expect(res.assignmentError).toMatch(/failed with 400/);
    const c = ghl.contacts.get(res.contactId)!;
    expect(c.tags).toContain(TAGS.waiting);
    expect(ghl.field(c.id, "inbound_at")).toBe("2026-11-28T16:00:00.000Z");
    expect(ghl.field(c.id, "agent_id")).toBe("l1");
  });

  it("clears minutes_to_respond for a returning contact", async () => {
    const { deps, ghl, clock } = makeHarness();
    const lead = makeLead({ intent: "sell" });
    const first = await processLead(deps, lead);
    clock.advanceMinutes(2);
    await recordFirstResponse(deps, first.contactId, clock.now);
    expect(ghl.field(first.contactId, "minutes_to_respond")).toBe(2);
    clock.advanceMinutes(60 * 24);
    await processLead(deps, { ...lead, receivedAt: clock.now.toISOString() });
    expect(ghl.field(first.contactId, "minutes_to_respond")).toBe("");
  });
});
