import { readFileSync } from "node:fs";
import { generateKeyPairSync, sign } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TAGS } from "@sooner/core";
import { makeHarness } from "@sooner/core/testing";
import worker, { handleRequest, resetWebhookDedupe, runScheduled } from "../src/index.ts";
import type { Env } from "../src/env.ts";

const fixture = (p: string) => readFileSync(new URL(`../../../fixtures/${p}`, import.meta.url), "utf8");
const baseEnv: Env = {
  GHL_TOKEN: "tok_test",
  GHL_LOCATION_ID: "demoLoc1",
  INGEST_KEY: "ingest_test",
  ALLOWED_ORIGINS: "https://demo.example.com",
};

function post(path: string, body: string, headers: Record<string, string> = {}) {
  return new Request(`https://stl.example.com${path}`, {
    method: "POST",
    body,
    headers: { "content-type": "application/json", ...headers },
  });
}
const authed = { authorization: "Bearer ingest_test" };

beforeEach(() => resetWebhookDedupe());

describe("routes", () => {
  it("answers /health without needing configuration", async () => {
    const res = await handleRequest(new Request("https://stl.example.com/health"), {});
    expect(res.status).toBe(200);
  });

  it("404s unknown paths and 405s GET on ingest", async () => {
    const { deps } = makeHarness();
    expect(
      (await handleRequest(new Request("https://stl.example.com/nope"), baseEnv, undefined, { deps })).status,
    ).toBe(404);
    expect(
      (await handleRequest(new Request("https://stl.example.com/ingest/form"), baseEnv, undefined, { deps }))
        .status,
    ).toBe(405);
  });

  it("returns 503 without leaking details when the service is not configured", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await handleRequest(post("/ingest/form", "{}", authed), {});
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: "Service is not configured." });
    spy.mockRestore();
  });

  it("refuses to run against a blocked location", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await handleRequest(post("/ingest/form", "{}", authed), {
      ...baseEnv,
      GHL_BLOCKED_LOCATION_IDS: "demoLoc1",
    });
    expect(res.status).toBe(503);
    spy.mockRestore();
  });
});

describe("ingest", () => {
  it("rejects a request with no key and no allowed origin", async () => {
    const { deps } = makeHarness();
    const res = await handleRequest(
      post("/ingest/form", fixture("forms/buyer-luxury.json")),
      baseEnv,
      undefined,
      { deps },
    );
    expect(res.status).toBe(401);
  });

  it("accepts a form from an allowed origin and routes it", async () => {
    const { deps, ghl } = makeHarness();
    const res = await handleRequest(
      post("/ingest/form", fixture("forms/buyer-luxury.json"), { origin: "https://demo.example.com" }),
      baseEnv,
      undefined,
      { deps },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { outcome: string; contactId: string };
    expect(body.outcome).toBe("assigned");
    expect(ghl.contacts.get(body.contactId)!.tags).toContain(TAGS.waiting);
  });

  it("rejects a form from another origin", async () => {
    const { deps } = makeHarness();
    const res = await handleRequest(
      post("/ingest/form", fixture("forms/buyer-luxury.json"), { origin: "https://evil.example.org" }),
      baseEnv,
      undefined,
      { deps },
    );
    expect(res.status).toBe(401);
  });

  it("rejects honeypot spam without creating a contact", async () => {
    const { deps, ghl } = makeHarness();
    const res = await handleRequest(
      post("/ingest/form", fixture("forms/honeypot-spam.json"), authed),
      baseEnv,
      undefined,
      { deps },
    );
    expect(res.status).toBe(400);
    expect(ghl.contacts.size).toBe(0);
  });

  it("ingests call tracking with a key and refuses origin-only access", async () => {
    const { deps, ghl } = makeHarness();
    const body = fixture("calls/missed-call-seller.json");
    expect(
      (
        await handleRequest(
          post("/ingest/call", body, { origin: "https://demo.example.com" }),
          baseEnv,
          undefined,
          { deps },
        )
      ).status,
    ).toBe(401);
    const res = await handleRequest(post("/ingest/call", body, authed), baseEnv, undefined, { deps });
    expect(res.status).toBe(200);
    expect(ghl.contacts.size).toBe(1);
  });

  it("ingests a raw portal email body", async () => {
    const { deps, ghl } = makeHarness();
    const res = await handleRequest(
      new Request("https://stl.example.com/ingest/portal-email", {
        method: "POST",
        body: fixture("portal-emails/buyer-showing.eml"),
        headers: { "content-type": "message/rfc822", ...authed },
      }),
      baseEnv,
      undefined,
      { deps },
    );
    expect(res.status).toBe(200);
    expect([...ghl.contacts.values()][0]!.tags).toContain("lead-portal");
  });

  it("rejects invalid JSON and oversized bodies with 400", async () => {
    const { deps } = makeHarness();
    expect(
      (await handleRequest(post("/ingest/form", "{nope", authed), baseEnv, undefined, { deps })).status,
    ).toBe(400);
    expect(
      (await handleRequest(post("/ingest/form", "x".repeat(70_000), authed), baseEnv, undefined, { deps }))
        .status,
    ).toBe(400);
  });

  it("maps a HighLevel outage to 502", async () => {
    const { deps, ghl } = makeHarness();
    ghl.failNext("upsertContact");
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await handleRequest(
      post("/ingest/form", fixture("forms/buyer-luxury.json"), authed),
      baseEnv,
      undefined,
      { deps },
    );
    expect(res.status).toBe(502);
    spy.mockRestore();
  });
});

describe("webhooks", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const env: Env = { ...baseEnv, GHL_WEBHOOK_PUBLIC_KEY: pem };
  const signed = (body: string) => ({
    "x-ghl-signature": sign(null, Buffer.from(body), privateKey).toString("base64"),
  });

  async function setupLead() {
    const h = makeHarness();
    const res = await handleRequest(
      post("/ingest/form", fixture("forms/buyer-luxury.json"), authed),
      baseEnv,
      undefined,
      { deps: h.deps },
    );
    const { contactId } = (await res.json()) as { contactId: string };
    return { ...h, contactId };
  }
  const evt = (contactId: string, webhookId = "wh1") =>
    JSON.stringify({ ...JSON.parse(fixture("webhooks/outbound-sms-agent.json")), contactId, webhookId });

  it("accepts a correctly signed outbound message and stamps the response", async () => {
    const h = await setupLead();
    const body = evt(h.contactId);
    const res = await handleRequest(post("/webhooks/ghl", body, signed(body)), env, undefined, {
      deps: h.deps,
    });
    expect(res.status).toBe(200);
    expect(h.ghl.contacts.get(h.contactId)!.tags).toContain(TAGS.answered);
  });

  it("rejects a bad or missing signature", async () => {
    const h = await setupLead();
    const body = evt(h.contactId);
    expect((await handleRequest(post("/webhooks/ghl", body), env, undefined, { deps: h.deps })).status).toBe(
      401,
    );
    const other = generateKeyPairSync("ed25519").privateKey;
    const bad = { "x-ghl-signature": sign(null, Buffer.from(body), other).toString("base64") };
    expect(
      (await handleRequest(post("/webhooks/ghl", body, bad), env, undefined, { deps: h.deps })).status,
    ).toBe(401);
    expect(
      (
        await handleRequest(
          post("/webhooks/ghl", body, { "x-ghl-signature": "not base64!!" }),
          env,
          undefined,
          { deps: h.deps },
        )
      ).status,
    ).toBe(401);
    expect(h.ghl.contacts.get(h.contactId)!.tags).toContain(TAGS.waiting);
  });

  it("rejects a body that was changed after signing", async () => {
    const h = await setupLead();
    const body = evt(h.contactId);
    const res = await handleRequest(post("/webhooks/ghl", body + " ", signed(body)), env, undefined, {
      deps: h.deps,
    });
    expect(res.status).toBe(401);
  });

  it("fails closed when no verification key is configured", async () => {
    const h = await setupLead();
    const res = await handleRequest(post("/webhooks/ghl", evt(h.contactId)), baseEnv, undefined, {
      deps: h.deps,
    });
    expect(res.status).toBe(503);
  });

  it("allows unsigned webhooks only when explicitly enabled", async () => {
    const h = await setupLead();
    const res = await handleRequest(
      post("/webhooks/ghl", evt(h.contactId)),
      { ...baseEnv, ALLOW_UNSIGNED_WEBHOOKS: "true" },
      undefined,
      { deps: h.deps },
    );
    expect(res.status).toBe(200);
  });

  it("dedupes a retried webhook by webhookId", async () => {
    const h = await setupLead();
    const body = evt(h.contactId, "wh-dup");
    await handleRequest(post("/webhooks/ghl", body, signed(body)), env, undefined, { deps: h.deps });
    const calls = h.ghl.calls.length;
    const again = await handleRequest(post("/webhooks/ghl", body, signed(body)), env, undefined, {
      deps: h.deps,
    });
    expect(await again.json()).toEqual({ ok: true, duplicate: true });
    expect(h.ghl.calls.length).toBe(calls);
  });

  it("does the work after responding when the runtime provides waitUntil", async () => {
    const h = await setupLead();
    const pending: Promise<unknown>[] = [];
    const body = evt(h.contactId, "wh-ctx");
    const res = await handleRequest(
      post("/webhooks/ghl", body, signed(body)),
      env,
      { waitUntil: (p) => void pending.push(p) },
      { deps: h.deps },
    );
    expect(res.status).toBe(200);
    await Promise.all(pending);
    expect(h.ghl.contacts.get(h.contactId)!.tags).toContain(TAGS.answered);
  });
});

describe("scheduled", () => {
  it("exposes fetch and scheduled handlers for the Workers runtime", () => {
    expect(typeof worker.fetch).toBe("function");
    expect(typeof worker.scheduled).toBe("function");
  });

  it("escalates stale waiting leads on the cron sweep", async () => {
    const h = makeHarness();
    const res = await handleRequest(
      post(
        "/ingest/form",
        JSON.stringify({ name: "Sweep Test", email: "sweep@example.com", message: "Want to buy a house" }),
        authed,
      ),
      baseEnv,
      undefined,
      { deps: h.deps },
    );
    expect(res.status).toBe(200);
    h.clock.advanceMinutes(15);
    await runScheduled(baseEnv, { deps: h.deps });
    expect(h.ghl.tasks).toHaveLength(1);
  });

  it("does not throw when the service is not configured", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await expect(runScheduled({})).resolves.toBeUndefined();
    spy.mockRestore();
  });
});

describe("dashboard", () => {
  const get = (path: string, headers: Record<string, string> = {}) =>
    new Request(`https://stl.example.com${path}`, { headers });

  it("serves the page with a strict content security policy and no inline handlers", async () => {
    const res = await handleRequest(get("/dashboard"), {});
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const csp = res.headers.get("content-security-policy")!;
    const nonce = /script-src 'nonce-([a-f0-9]+)'/.exec(csp)![1]!;
    const html = await res.text();
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(csp).toContain("default-src 'none'");
    expect(html).not.toMatch(/\son[a-z]+=/);
    expect(html).not.toContain("innerHTML");
    expect(html).toContain("fictional");
  });

  it("uses a fresh nonce per response", async () => {
    const a = (await handleRequest(get("/dashboard"), {})).headers.get("content-security-policy");
    const b = (await handleRequest(get("/dashboard"), {})).headers.get("content-security-policy");
    expect(a).not.toBe(b);
  });

  it("serves sample metrics without credentials and without touching HighLevel", async () => {
    const { deps, ghl } = makeHarness();
    const res = await handleRequest(get("/api/metrics/sample?days=7"), {}, undefined, { deps });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { source: string; windowDays: number; metrics: { total: number } };
    expect(body).toMatchObject({ source: "sample", windowDays: 7 });
    expect(body.metrics.total).toBeGreaterThan(0);
    expect(ghl.calls).toEqual([]);
  });

  it("works for the sample route even when HighLevel is not configured", async () => {
    const res = await handleRequest(get("/api/metrics/sample"), {});
    expect(res.status).toBe(200);
  });

  it("requires the key for live metrics", async () => {
    const { deps } = makeHarness();
    expect((await handleRequest(get("/api/metrics"), baseEnv, undefined, { deps })).status).toBe(401);
    expect(
      (
        await handleRequest(get("/api/metrics", { authorization: "Bearer wrong" }), baseEnv, undefined, {
          deps,
        })
      ).status,
    ).toBe(401);
  });

  it("returns live metrics with the key", async () => {
    const h = makeHarness();
    await handleRequest(
      post("/ingest/form", fixture("forms/buyer-luxury.json"), authed),
      baseEnv,
      undefined,
      { deps: h.deps },
    );
    const res = await handleRequest(get("/api/metrics", authed), baseEnv, undefined, { deps: h.deps });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { source: string; metrics: { total: number } };
    expect(body).toMatchObject({ source: "highlevel", metrics: { total: 1 } });
  });

  it("allows keyless live reads only when DASHBOARD_PUBLIC is true", async () => {
    const { deps } = makeHarness();
    const res = await handleRequest(
      get("/api/metrics"),
      { ...baseEnv, DASHBOARD_PUBLIC: "true" },
      undefined,
      { deps },
    );
    expect(res.status).toBe(200);
  });

  it("rejects non GET and reports misconfiguration as 503", async () => {
    expect((await handleRequest(post("/api/metrics", "{}", authed), baseEnv)).status).toBe(405);
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await handleRequest(get("/api/metrics", authed), { INGEST_KEY: "ingest_test" });
    expect(res.status).toBe(503);
    spy.mockRestore();
  });

  it("maps a HighLevel outage during a live read to 502", async () => {
    const { deps, ghl } = makeHarness();
    ghl.failNext("getFieldMap");
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await handleRequest(get("/api/metrics", authed), baseEnv, undefined, { deps });
    expect(res.status).toBe(502);
    spy.mockRestore();
  });
});
