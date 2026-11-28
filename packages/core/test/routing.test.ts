import { describe, expect, it } from "vitest";
import { routeLead, ruleMatches } from "../src/index.ts";
import { TEST_AGENTS, TEST_RULES, makeLead } from "../src/testing/index.ts";

const on = { routingEnabled: true };

describe("routing rules", () => {
  it("sends luxury ZIP buyers to the Luxury team", () => {
    const r = routeLead(
      makeLead({ intent: "buy", postalCode: "73116", channel: "portal" }),
      TEST_RULES,
      TEST_AGENTS,
      on,
    );
    expect(r.ruleId).toBe("lux");
    expect(r.team).toBe("Luxury");
    expect(r.candidates.map((a) => a.id)).toEqual(["x1"]);
  });

  it("uses sortOrder so a lower number wins", () => {
    const lead = makeLead({ intent: "buy", postalCode: "73116", channel: "portal" });
    const rules = [...TEST_RULES].reverse();
    expect(routeLead(lead, rules, TEST_AGENTS, on).ruleId).toBe("lux");
  });

  it("sends sellers to Listings regardless of channel", () => {
    expect(routeLead(makeLead({ intent: "sell", channel: "call" }), TEST_RULES, TEST_AGENTS, on).team).toBe(
      "Listings",
    );
  });

  it("blank criteria match anything", () => {
    const rule = { id: "any", name: "Any", team: "Listings", sortOrder: 1 };
    expect(ruleMatches(rule, makeLead())).toBe(true);
  });

  it("requires a ZIP when the rule has ZIP prefixes", () => {
    const lead = makeLead({ intent: "buy", postalCode: undefined });
    expect(ruleMatches(TEST_RULES[0]!, lead)).toBe(false);
  });

  it("skips inactive rules", () => {
    const rule = { ...TEST_RULES[1]!, active: false };
    expect(ruleMatches(rule, makeLead({ intent: "sell" }))).toBe(false);
  });

  it("falls back to every active agent when no rule matches", () => {
    const r = routeLead(makeLead({ intent: "invest" }), TEST_RULES, TEST_AGENTS, on);
    expect(r.ruleId).toBeNull();
    expect(r.usedFallback).toBe(true);
    expect(r.candidates.map((a) => a.id)).toEqual(["a1", "a2", "l1", "x1"]);
  });

  it("falls back when the matched team has no active agents", () => {
    const agents = TEST_AGENTS.map((a) => (a.team === "Listings" ? { ...a, active: false } : a));
    const r = routeLead(makeLead({ intent: "sell" }), TEST_RULES, agents, on);
    expect(r.ruleId).toBe("sell");
    expect(r.usedFallback).toBe(true);
    expect(r.candidates.length).toBe(3);
  });

  it("ignores rules when routing is switched off", () => {
    const r = routeLead(makeLead({ intent: "sell" }), TEST_RULES, TEST_AGENTS, { routingEnabled: false });
    expect(r.ruleId).toBeNull();
    expect(r.candidates.length).toBe(4);
  });
});
