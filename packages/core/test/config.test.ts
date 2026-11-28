import { describe, expect, it } from "vitest";
import {
  ConfigError,
  GhlClient,
  LocationGuardError,
  assertLocationAllowed,
  loadGhlConfig,
} from "../src/index.ts";

const base = { GHL_TOKEN: "tok_test", GHL_LOCATION_ID: "demoLoc1" };

describe("loadGhlConfig", () => {
  it("applies defaults", () => {
    const c = loadGhlConfig(base);
    expect(c).toMatchObject({
      baseUrl: "https://services.leadconnectorhq.com",
      apiVersion: "v3",
      usersApiVersion: "2023-02-21",
      sampleTag: "sample-data",
      requestTimeoutMs: 15000,
    });
  });

  it("is configurable for a sandbox or a paid plan sub-account", () => {
    const c = loadGhlConfig({
      ...base,
      GHL_BASE_URL: "https://example.test/",
      GHL_API_VERSION: "v3",
      GHL_COMPANY_ID: "co1",
      SAMPLE_TAG: "demo-data",
      GHL_ALLOWED_LOCATION_IDS: "demoLoc1, other",
    });
    expect(c.baseUrl).toBe("https://example.test");
    expect(c.companyId).toBe("co1");
    expect(c.allowedLocationIds).toEqual(["demoLoc1", "other"]);
    expect(c.sampleTag).toBe("demo-data");
  });

  it("requires a token and a location", () => {
    expect(() => loadGhlConfig({ GHL_LOCATION_ID: "x" })).toThrow(ConfigError);
    expect(() => loadGhlConfig({ GHL_TOKEN: "x" })).toThrow(ConfigError);
  });
});

describe("location guard", () => {
  it("refuses a blocked location", () => {
    expect(() => loadGhlConfig({ ...base, GHL_BLOCKED_LOCATION_IDS: "demoLoc1" })).toThrow(
      LocationGuardError,
    );
  });
  it("refuses a location that is not on the allow list", () => {
    expect(() => loadGhlConfig({ ...base, GHL_ALLOWED_LOCATION_IDS: "someOther" })).toThrow(
      /not on GHL_ALLOWED/,
    );
  });
  it("blocked wins over allowed", () => {
    expect(() => assertLocationAllowed("a", ["a"], ["a"])).toThrow(LocationGuardError);
  });
  it("the client enforces the guard even when built directly", () => {
    const config = { ...loadGhlConfig(base), blockedLocationIds: ["demoLoc1"] };
    expect(() => new GhlClient(config)).toThrow(LocationGuardError);
  });
});
