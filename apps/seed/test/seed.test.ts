import { describe, expect, it } from "vitest";
import { TAGS, computeMetrics } from "@sooner/core";
import { makeHarness } from "@sooner/core/testing";
import { applySeed } from "../src/apply.ts";
import { generateSeed, summarize } from "../src/seed-data.ts";

const NOW = new Date("2026-11-28T16:00:00.000Z");

describe("seed data", () => {
  it("is deterministic", () => {
    expect(generateSeed({ now: NOW })).toEqual(generateSeed({ now: NOW }));
    expect(generateSeed({ now: NOW, seed: 1 })).not.toEqual(generateSeed({ now: NOW, seed: 2 }));
  });

  it("is clearly fictional: example.com emails and 555-01xx phones only", () => {
    const seed = generateSeed({ now: NOW, count: 200 });
    expect(seed).toHaveLength(200);
    for (const s of seed) {
      expect(s.lead.email).toMatch(/@example\.com$/);
      expect(s.lead.phone).toMatch(/^\+1(405|918|580)55501\d\d$/);
    }
  });

  it("has unique contacts and no future timestamps", () => {
    const seed = generateSeed({ now: NOW, count: 150 });
    expect(new Set(seed.map((s) => s.lead.email)).size).toBe(150);
    for (const s of seed) expect(new Date(s.lead.receivedAt).getTime()).toBeLessThanOrEqual(NOW.getTime());
  });

  it("leaves the newest leads waiting so the dashboard has live rows", () => {
    const sum = summarize(generateSeed({ now: NOW }), 10, NOW);
    expect(sum.total).toBe(100);
    expect(sum.waiting).toBeGreaterThan(0);
    expect(sum.answered + sum.waiting).toBe(100);
  });
});

describe("applySeed", () => {
  it("loads the seed through the real pipeline and escalates the stale waiting leads", async () => {
    const h = makeHarness(NOW);
    const seed = generateSeed({ now: NOW, count: 60 });
    const report = await applySeed(h.deps, seed);
    expect(report.errors).toEqual([]);
    expect(report.created).toBe(60);
    expect(report.answered + report.waiting).toBe(60);
    expect(h.ghl.contacts.size).toBe(60);
    for (const c of h.ghl.contacts.values()) expect(c.tags).toContain("sample-data");
    const escalated = [...h.ghl.contacts.values()].filter((c) => c.tags.includes(TAGS.escalated));
    expect(escalated.length).toBe(report.escalated);
    expect(report.escalated).toBeGreaterThan(0);
  });

  it("produces data the metrics code can read", async () => {
    const h = makeHarness(NOW);
    await applySeed(h.deps, generateSeed({ now: NOW, count: 60 }));
    const records = [...h.ghl.contacts.values()].map((c) => ({
      contactId: c.id,
      agentId: String(h.ghl.field(c.id, "agent_id") ?? ""),
      source: String(h.ghl.field(c.id, "lead_channel") ?? ""),
      inboundAt: String(h.ghl.field(c.id, "inbound_at")),
      firstResponseAt: (h.ghl.field(c.id, "first_response_at") as string) || null,
    }));
    const m = computeMetrics(records, 5, NOW);
    expect(m.total).toBe(60);
    expect(m.medianMinutes).not.toBeNull();
    expect(m.byAgent.length).toBeGreaterThan(1);
  });
});
