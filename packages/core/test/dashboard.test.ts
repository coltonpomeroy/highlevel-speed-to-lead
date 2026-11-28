import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  buildDashboard,
  buildSampleDashboard,
  clampDays,
  processLead,
  recordFirstResponse,
} from "../src/index.ts";
import { TEST_AGENTS, TEST_RULES, makeHarness, makeLead } from "../src/testing/index.ts";

describe("clampDays", () => {
  it("defaults, floors and caps", () => {
    expect(clampDays(undefined)).toBe(14);
    expect(clampDays("abc")).toBe(14);
    expect(clampDays("0")).toBe(14);
    expect(clampDays("7")).toBe(7);
    expect(clampDays("500")).toBe(90);
  });
});

describe("buildDashboard (live path against the fake)", () => {
  it("reports response times by agent and source from tags and custom fields", async () => {
    const h = makeHarness();
    const a = await processLead(
      h.deps,
      makeLead({ intent: "sell", channel: "web_form", receivedAt: "2026-11-28T15:50:00.000Z" }),
    );
    const b = await processLead(
      h.deps,
      makeLead({ intent: "buy", channel: "portal", receivedAt: "2026-11-28T15:50:00.000Z" }),
    );
    await processLead(
      h.deps,
      makeLead({ intent: "rent", channel: "call", receivedAt: "2026-11-28T15:55:00.000Z" }),
    );
    await recordFirstResponse(h.deps, a.contactId, new Date("2026-11-28T15:54:00.000Z"));
    await recordFirstResponse(h.deps, b.contactId, new Date("2026-11-28T16:00:00.000Z"));

    const d = await buildDashboard(h.deps, 14);
    expect(d.source).toBe("highlevel");
    expect(d.metrics).toMatchObject({ total: 3, answered: 2, waiting: 1, medianMinutes: 7, percentFast: 50 });
    expect(d.metrics.bySource.map((s) => s.key)).toEqual(["call", "portal", "web_form"]);
    expect(d.metrics.waitingNow).toHaveLength(1);
    expect(d.overdue).toBe(0);
    expect(d.agentNames["l1"]).toBeDefined();
    expect(d.truncated).toBe(false);
  });

  it("counts a waiting lead as overdue once it passes the escalation threshold", async () => {
    const h = makeHarness();
    await processLead(h.deps, makeLead({ receivedAt: "2026-11-28T15:30:00.000Z" }));
    expect((await buildDashboard(h.deps, 14)).overdue).toBe(1);
  });

  it("limits the window and ignores untracked contacts", async () => {
    const h = makeHarness();
    await processLead(h.deps, makeLead({ receivedAt: "2026-11-01T10:00:00.000Z" }));
    await processLead(h.deps, makeLead({ receivedAt: "2026-11-28T15:00:00.000Z" }));
    await h.ghl.upsertContact({ email: "untracked@example.com" });
    expect((await buildDashboard(h.deps, 7)).metrics.total).toBe(1);
    expect((await buildDashboard(h.deps, 90)).metrics.total).toBe(2);
  });

  it("does not write anything", async () => {
    const h = makeHarness();
    await processLead(h.deps, makeLead());
    const before = h.ghl.calls.length;
    await buildDashboard(h.deps, 14);
    const writes = h.ghl.calls
      .slice(before)
      .filter((c) => /^(upsert|update|add|remove|create|delete)/.test(c));
    expect(writes).toEqual([]);
  });

  it("pages through more than one page of contacts", async () => {
    const h = makeHarness();
    for (let i = 0; i < 130; i++) await processLead(h.deps, makeLead());
    expect((await buildDashboard(h.deps, 14)).metrics.total).toBe(130);
  });

  it("falls back to the contact record when search results omit custom fields", async () => {
    const h = makeHarness();
    await processLead(h.deps, makeLead());
    const original = h.ghl.searchContacts.bind(h.ghl);
    h.ghl.searchContacts = async (input) => {
      const res = await original(input);
      return { ...res, contacts: res.contacts.map((c) => ({ ...c, customFields: [] })) };
    };
    const d = await buildDashboard(h.deps, 14);
    expect(d.metrics.total).toBe(1);
    expect(h.ghl.calls).toContain("getContact");
  });
});

describe("buildSampleDashboard", () => {
  const config = { settings: DEFAULT_SETTINGS, rules: TEST_RULES, agents: TEST_AGENTS };
  const now = new Date("2026-11-28T16:00:00.000Z");

  it("is built from the fictional seed with no HighLevel call", async () => {
    const d = await buildSampleDashboard(config, now, 14);
    expect(d.source).toBe("sample");
    expect(d.metrics.total).toBe(100);
    expect(d.metrics.waiting).toBeGreaterThan(0);
    expect(d.metrics.medianMinutes).not.toBeNull();
    expect(d.metrics.byAgent.length).toBeGreaterThan(1);
    expect(d.metrics.bySource.length).toBeGreaterThan(1);
  });

  it("is deterministic for a given time", async () => {
    expect(await buildSampleDashboard(config, now, 14)).toEqual(await buildSampleDashboard(config, now, 14));
  });

  it("shrinks with the window", async () => {
    const week = await buildSampleDashboard(config, now, 7);
    const all = await buildSampleDashboard(config, now, 30);
    expect(week.metrics.total).toBeLessThan(all.metrics.total);
  });

  it("matches the numbers the real pipeline produces for the same leads", async () => {
    const { applySeedForTest } = await import("./helpers/apply-seed.ts");
    const live = await applySeedForTest(now);
    const sample = await buildSampleDashboard(
      { settings: live.settings, rules: live.rules, agents: live.agents },
      now,
      14,
    );
    expect(sample.metrics.total).toBe(live.dashboard.metrics.total);
    expect(sample.metrics.answered).toBe(live.dashboard.metrics.answered);
    expect(sample.metrics.medianMinutes).toBe(live.dashboard.metrics.medianMinutes);
    expect(sample.metrics.byAgent).toEqual(live.dashboard.metrics.byAgent);
  });
});

describe("lead names in the waiting list", () => {
  it("shows names to keyed callers and leaves them out when asked", async () => {
    const h = makeHarness();
    await processLead(
      h.deps,
      makeLead({ firstName: "Jordan", lastName: "Testwell", receivedAt: "2026-11-28T15:40:00.000Z" }),
    );
    const named = await buildDashboard(h.deps, 14);
    expect(named.metrics.waitingNow[0]!.name).toBe("Jordan Testwell");
    const anon = await buildDashboard(h.deps, 14, { includeNames: false });
    expect(anon.metrics.waitingNow[0]).not.toHaveProperty("name");
    expect(JSON.stringify(anon)).not.toContain("Testwell");
  });

  it("the sample dashboard lists fictional lead names", async () => {
    const d = await buildSampleDashboard(
      { settings: DEFAULT_SETTINGS, rules: TEST_RULES, agents: TEST_AGENTS },
      new Date("2026-11-28T16:00:00.000Z"),
      14,
    );
    expect(d.metrics.waitingNow.length).toBeGreaterThan(0);
    for (const w of d.metrics.waitingNow) expect(w.name).toMatch(/\S+ \S+/);
  });
});
