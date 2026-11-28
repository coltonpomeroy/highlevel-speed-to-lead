import { describe, expect, it } from "vitest";
import { GhlApiError, GhlClient, GhlRateLimitError, loadGhlConfig, STL_FIELDS } from "../src/index.ts";

interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

function setup(responses: (Response | Error)[], over: Record<string, string> = {}) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  let t = 1_000_000;
  const queue = [...responses];
  const fetchFn: typeof fetch = async (input, init) => {
    calls.push({
      method: String(init?.method),
      url: new URL(String(input)),
      headers: init?.headers as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const next = queue.shift();
    if (!next) throw new Error("no response queued");
    if (next instanceof Error) throw next;
    return next;
  };
  const config = loadGhlConfig({ GHL_TOKEN: "tok_test", GHL_LOCATION_ID: "demoLoc1", ...over });
  const client = new GhlClient(config, {
    fetch: fetchFn,
    sleep: async (ms) => void sleeps.push(ms),
    now: () => t,
  });
  return { client, calls, sleeps, advance: (ms: number) => (t += ms) };
}

const ok = (body: unknown, headers: Record<string, string> = {}, status = 200) =>
  new Response(JSON.stringify(body), { status, headers });

describe("GhlClient requests", () => {
  it("sends bearer auth and the version header, and scopes upsert to the configured location", async () => {
    const { client, calls } = setup([
      ok({ contact: { id: "c1", tags: ["x"], customFields: [] }, new: true }, {}, 201),
    ]);
    const res = await client.upsertContact({ firstName: "A", email: "a@example.com" });
    expect(res.isNew).toBe(true);
    expect(res.contact.id).toBe("c1");
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url.pathname).toBe("/contacts/upsert");
    expect(calls[0]!.headers).toMatchObject({ Authorization: "Bearer tok_test", Version: "v3" });
    expect(calls[0]!.body).toEqual({ locationId: "demoLoc1", firstName: "A", email: "a@example.com" });
  });

  it("targets the configured base url so a sandbox or paid plan works the same", async () => {
    const { client, calls } = setup([ok({ contact: { id: "c1" } })], {
      GHL_BASE_URL: "https://example.test",
    });
    await client.getContact("c1");
    expect(calls[0]!.url.origin).toBe("https://example.test");
  });

  it("maps update, tags and tasks onto the documented paths", async () => {
    const { client, calls } = setup([ok({}), ok({}), ok({}), ok({})]);
    await client.updateContact("c1", { assignedTo: "u1", customFields: [{ id: "f1", fieldValue: "v" }] });
    await client.addTags("c1", ["a"]);
    await client.removeTags("c1", ["b"]);
    await client.createTask("c1", { title: "T", dueDate: "2026-11-28T16:00:00.000Z", assignedTo: "u1" });
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      "PUT /contacts/c1",
      "POST /contacts/c1/tags",
      "DELETE /contacts/c1/tags",
      "POST /contacts/c1/tasks",
    ]);
    expect(calls[3]!.body).toMatchObject({ completed: false, assignedTo: "u1" });
  });

  it("deletes a contact by id", async () => {
    const { client, calls } = setup([ok({ succeded: true })]);
    await client.deleteContact("c 1");
    expect(`${calls[0]!.method} ${calls[0]!.url.pathname}`).toBe("DELETE /contacts/c%201");
  });

  it("skips tag calls with nothing to do", async () => {
    const { client, calls } = setup([]);
    await client.addTags("c1", []);
    await client.removeTags("c1", []);
    expect(calls).toHaveLength(0);
  });

  it("searches contacts by tag and returns a cursor only for a full page", async () => {
    const full = [
      { id: "1", searchAfter: [10, "1"] },
      { id: "2", searchAfter: [20, "2"] },
    ];
    const { client, calls } = setup([
      ok({ contacts: full, total: 5 }),
      ok({ contacts: [full[0]], total: 1 }),
    ]);
    const a = await client.searchContacts({
      filters: [{ field: "tags", operator: "eq", value: "st-waiting" }],
      pageLimit: 2,
    });
    expect(a.nextCursor).toEqual([20, "2"]);
    expect(calls[0]!.body).toMatchObject({ locationId: "demoLoc1", pageLimit: 2 });
    const b = await client.searchContacts({ filters: [], pageLimit: 2, searchAfter: a.nextCursor });
    expect(b.nextCursor).toBeUndefined();
    expect(calls[1]!.body).toMatchObject({ searchAfter: [20, "2"] });
  });

  it("uses the users api version and company id for the users search", async () => {
    const { client, calls } = setup(
      [ok({ users: [{ id: "u1", name: "Avery Sample", email: "a@example.com" }] })],
      {
        GHL_COMPANY_ID: "co1",
      },
    );
    const users = await client.searchUsers();
    expect(users).toEqual([{ id: "u1", name: "Avery Sample", email: "a@example.com" }]);
    expect(calls[0]!.headers.Version).toBe("2023-02-21");
    expect(calls[0]!.url.searchParams.get("companyId")).toBe("co1");
    expect(calls[0]!.url.searchParams.get("locationId")).toBe("demoLoc1");
  });

  it("lists users with GET /users/ when there is no company id (/users/search needs one, confirmed live)", async () => {
    const { client, calls } = setup([ok({ users: [] })]);
    expect(await client.searchUsers()).toEqual([]);
    expect(calls[0]!.url.pathname).toBe("/users/");
    expect(calls[0]!.url.searchParams.get("locationId")).toBe("demoLoc1");
    expect(calls[0]!.url.searchParams.has("companyId")).toBe(false);
  });

  it("throws a typed error with the status for other failures", async () => {
    const { client } = setup([new Response("nope", { status: 422 })]);
    await expect(client.getContact("c1")).rejects.toMatchObject({ name: "GhlApiError", status: 422 });
  });
});

describe("rate limits and retries", () => {
  it("waits ten seconds after a 429 then retries", async () => {
    const { client, sleeps } = setup([
      new Response("{}", {
        status: 429,
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-daily-remaining": "1000" },
      }),
      ok({ contact: { id: "c1" } }),
    ]);
    const c = await client.getContact("c1");
    expect(c.id).toBe("c1");
    expect(sleeps).toContain(10_000);
  });

  it("gives up after the retry budget", async () => {
    const r = () => new Response("{}", { status: 429, headers: { "x-ratelimit-daily-remaining": "9" } });
    const { client } = setup([r(), r(), r()], { GHL_MAX_RETRIES: "2" });
    await expect(client.getContact("c1")).rejects.toBeInstanceOf(GhlRateLimitError);
  });

  it("does not wait out an exhausted daily limit", async () => {
    const { client, sleeps } = setup([
      new Response("{}", {
        status: 429,
        headers: { "x-ratelimit-daily-remaining": "0", "x-ratelimit-daily-reset": "50000000" },
      }),
    ]);
    await expect(client.getContact("c1")).rejects.toBeInstanceOf(GhlRateLimitError);
    expect(sleeps).toHaveLength(0);
  });

  it("throttles before the burst window is exhausted", async () => {
    const { client, sleeps } = setup([
      ok(
        { contact: { id: "c1" } },
        {
          "x-ratelimit-remaining": "1",
          "x-ratelimit-interval-milliseconds": "10000",
          "x-ratelimit-max": "100",
        },
      ),
      ok({ contact: { id: "c2" } }),
    ]);
    await client.getContact("c1");
    await client.getContact("c2");
    expect(sleeps).toEqual([10_000]);
  });

  it("does not throttle when the window has passed", async () => {
    const { client, sleeps, advance } = setup([
      ok({ contact: { id: "c1" } }, { "x-ratelimit-remaining": "0" }),
      ok({ contact: { id: "c2" } }),
    ]);
    await client.getContact("c1");
    advance(11_000);
    await client.getContact("c2");
    expect(sleeps).toHaveLength(0);
  });

  it("retries a timeout on a safe write but reports it on a task create", async () => {
    const abort = Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
    const a = setup([abort, ok({ contact: { id: "c1", tags: [], customFields: [] }, new: true })]);
    expect((await a.client.upsertContact({ email: "a@example.com" })).contact.id).toBe("c1");
    const b = setup([abort]);
    await expect(
      b.client.createTask("c1", { title: "t", dueDate: "2026-11-28T00:00:00.000Z" }),
    ).rejects.toMatchObject({
      name: "GhlApiError",
      status: 0,
    });
  });

  it("retries a 503 on an idempotent read but not on a plain write", async () => {
    const a = setup([new Response("x", { status: 503 }), ok({ contact: { id: "c1" } })]);
    expect((await a.client.getContact("c1")).id).toBe("c1");
    const b = setup([new Response("x", { status: 503 })]);
    await expect(
      b.client.createTask("c1", { title: "t", dueDate: "2026-11-28T00:00:00.000Z" }),
    ).rejects.toBeInstanceOf(GhlApiError);
  });
});

describe("custom fields", () => {
  const listed = {
    customFields: STL_FIELDS.slice(0, 3).map((f, i) => ({
      id: `id${i}`,
      name: f.name,
      fieldKey: `contact.stl_${f.key}`,
    })),
  };

  it("maps field ids by key and caches the result", async () => {
    const { client, calls } = setup([ok(listed)]);
    const map = await client.getFieldMap();
    expect(map).toEqual({ inbound_at: "id0", first_response_at: "id1", minutes_to_respond: "id2" });
    await client.getFieldMap();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.searchParams.get("model")).toBe("contact");
  });

  it("creates only the missing fields", async () => {
    const { client, calls } = setup([
      ok(listed),
      ...Array.from({ length: STL_FIELDS.length - 3 }, () => ok({}, {}, 201)),
      ok(listed),
    ]);
    const created = await client.ensureCustomFields();
    expect(created).toHaveLength(STL_FIELDS.length - 3);
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(STL_FIELDS.length - 3);
    expect(posts[0]!.body).toMatchObject({ model: "contact", dataType: "TEXT" });
  });
});
