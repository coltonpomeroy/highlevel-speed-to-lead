import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ValidationError,
  dedupeLeads,
  extractZip,
  fromCallTracking,
  fromWebForm,
  normalizeEmail,
  normalizePhone,
  parseIntent,
  parsePortalEmail,
  splitName,
} from "../src/index.ts";
import { makeLead } from "../src/testing/index.ts";

const fx = (p: string) => readFileSync(new URL(`../../../fixtures/${p}`, import.meta.url), "utf8");
const NOW = new Date("2026-11-28T18:00:00.000Z");

describe("field normalizers", () => {
  it("lowercases and validates email", () => {
    expect(normalizeEmail("  Jordan.Example@Example.com ")).toBe("jordan.example@example.com");
    expect(normalizeEmail("not an email")).toBeUndefined();
    expect(normalizeEmail(42)).toBeUndefined();
  });

  it.each([
    ["(405) 555-0142", "+14055550142"],
    ["405.555.0142", "+14055550142"],
    ["1-405-555-0142", "+14055550142"],
    ["+1 580 555 0188", "+15805550188"],
    ["+44 20 7946 0958", "+442079460958"],
  ])("normalizes phone %s", (input, out) => {
    expect(normalizePhone(input)).toBe(out);
  });

  it("rejects unusable phones", () => {
    expect(normalizePhone("555-0142")).toBeUndefined();
    expect(normalizePhone("")).toBeUndefined();
    expect(normalizePhone("+123")).toBeUndefined();
  });

  it("extracts the last ZIP in text", () => {
    expect(extractZip("214 Sample Oak Ln, Oklahoma City, OK 73116")).toBe("73116");
    expect(extractZip("73116-1234")).toBe("73116");
    expect(extractZip("no zip here")).toBeUndefined();
  });

  it("splits names", () => {
    expect(splitName("  Mary  Ann Smith ")).toEqual({ firstName: "Mary", lastName: "Ann Smith" });
    expect(splitName("Cher")).toEqual({ firstName: "Cher", lastName: "" });
  });

  it.each([
    ["I want to sell my house", "sell"],
    ["Is this unit available to rent?", "rent"],
    ["Looking for investment property", "invest"],
    ["schedule a showing", "buy"],
    ["hello", "unknown"],
  ])("reads intent from %s", (text, intent) => {
    expect(parseIntent(text)).toBe(intent);
  });
});

describe("web form", () => {
  it("normalizes a luxury buyer", () => {
    const lead = fromWebForm(JSON.parse(fx("forms/buyer-luxury.json")), NOW);
    expect(lead).toMatchObject({
      channel: "web_form",
      intent: "buy",
      email: "sawyer.demoson@example.com",
      phone: "+15395550177",
      postalCode: "73116",
      firstName: "Sawyer",
      sourceId: "fixture-form-0001",
      receivedAt: "2026-11-28T15:00:00.000Z",
    });
  });

  it("rejects the honeypot", () => {
    expect(() => fromWebForm(JSON.parse(fx("forms/honeypot-spam.json")), NOW)).toThrow(ValidationError);
  });

  it("requires an email or a phone", () => {
    expect(() => fromWebForm({ name: "No Contact" }, NOW)).toThrow(/email or phone/);
  });

  it("falls back to now when the timestamp is bad", () => {
    const lead = fromWebForm({ name: "A B", email: "a@example.com", submitted_at: "garbage" }, NOW);
    expect(lead.receivedAt).toBe(NOW.toISOString());
  });
});

describe("portal email", () => {
  it("parses a buyer showing request", () => {
    const lead = parsePortalEmail(fx("portal-emails/buyer-showing.eml"), NOW);
    expect(lead).toMatchObject({
      channel: "portal",
      intent: "buy",
      name: "Jordan Example",
      email: "jordan.example@example.com",
      phone: "+15395550142",
      postalCode: "73116",
      source: "Sample Homes portal",
      sourceId: "<fixture-portal-0001@samplehomes.example>",
    });
    expect(lead.receivedAt).toBe("2026-11-28T16:02:11.000Z");
  });

  it("reads a seller from the subject", () => {
    const lead = parsePortalEmail(fx("portal-emails/seller-valuation.eml"), NOW);
    expect(lead.intent).toBe("sell");
    expect(lead.postalCode).toBe("73120");
  });

  it("accepts a phone only renter lead", () => {
    const lead = parsePortalEmail(fx("portal-emails/renter.eml"), NOW);
    expect(lead.intent).toBe("rent");
    expect(lead.email).toBeUndefined();
    expect(lead.phone).toBe("+15395550188");
  });

  it("handles CRLF line endings", () => {
    const crlf = fx("portal-emails/buyer-showing.eml").replace(/\n/g, "\r\n");
    expect(parsePortalEmail(crlf, NOW).email).toBe("jordan.example@example.com");
  });

  it("rejects an empty message", () => {
    expect(() => parsePortalEmail("", NOW)).toThrow(ValidationError);
  });
});

describe("call tracking", () => {
  it("treats a missed seller call as a lead", () => {
    const lead = fromCallTracking(JSON.parse(fx("calls/missed-call-seller.json")), NOW);
    expect(lead).toMatchObject({
      channel: "call",
      intent: "sell",
      name: "Quinn Samplestone",
      phone: "+15395550163",
      postalCode: "73118",
      sourceId: "fixture-call-0001",
    });
  });

  it("uses a placeholder name when the caller is unknown", () => {
    const lead = fromCallTracking(JSON.parse(fx("calls/answered-call-buyer.json")), NOW);
    expect(lead.name).toBe("Unknown Lead");
    expect(lead.phone).toBe("+15395550121");
  });
});

describe("dedupe", () => {
  it("merges leads that share an email or phone and keeps the earliest clock", () => {
    const a = makeLead({
      email: "x@example.com",
      phone: undefined,
      receivedAt: "2026-11-28T16:10:00.000Z",
      intent: "unknown",
    });
    const b = makeLead({ email: undefined, phone: "+14055550100", receivedAt: "2026-11-28T16:20:00.000Z" });
    const c = makeLead({
      email: "x@example.com",
      phone: "+14055550100",
      receivedAt: "2026-11-28T16:05:00.000Z",
      intent: "buy",
    });
    const d = makeLead({ email: "other@example.com", phone: "+14055550101" });
    const out = dedupeLeads([a, b, c, d]);
    expect(out).toHaveLength(2);
    const merged = out.find((l) => l.email === "x@example.com");
    expect(merged?.receivedAt).toBe("2026-11-28T16:05:00.000Z");
    expect(merged?.phone).toBe("+14055550100");
    expect(merged?.intent).toBe("buy");
  });
});
