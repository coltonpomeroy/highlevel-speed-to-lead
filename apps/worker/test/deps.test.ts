import { describe, expect, it } from "vitest";
import { GhlClient } from "@sooner/core";
import { buildDeps, loadSettings } from "../src/deps.ts";

const env = { GHL_TOKEN: "tok_test", GHL_LOCATION_ID: "demoLoc1" };

describe("buildDeps", () => {
  it("loads the bundled fictional agents and rules by default", () => {
    const deps = buildDeps(env);
    expect(deps.ghl).toBeInstanceOf(GhlClient);
    expect(deps.agents.length).toBe(7);
    expect(deps.rules.length).toBeGreaterThan(0);
    expect(deps.sampleTag).toBe("sample-data");
  });

  it("lets env override agents and rules", () => {
    const deps = buildDeps({ ...env, AGENTS_JSON: "[]", ROUTING_RULES_JSON: "[]" });
    expect(deps.agents).toEqual([]);
    expect(deps.rules).toEqual([]);
  });

  it("rejects malformed JSON overrides", () => {
    expect(() => buildDeps({ ...env, AGENTS_JSON: "{" })).toThrow(/AGENTS_JSON/);
  });

  it("reads tuning values and ignores nonsense", () => {
    expect(loadSettings({ ESCALATION_MINUTES: "20", FAST_RESPONSE_MINUTES: "-1" })).toMatchObject({
      escalationMinutes: 20,
      fastResponseMinutes: 5,
    });
  });
});
