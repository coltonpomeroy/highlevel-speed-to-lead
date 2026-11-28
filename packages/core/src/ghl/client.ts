import type { GhlConfig } from "../config.ts";
import { assertLocationAllowed } from "../config.ts";
import { STL_FIELDS, expectedFieldKey } from "../fields.ts";
import type {
  FieldMap,
  GhlApi,
  GhlContact,
  SearchContactsInput,
  SearchContactsResult,
  TaskInput,
  UpdateContactInput,
  UpsertContactInput,
} from "./api.ts";
import { RateLimiter } from "./rate-limit.ts";

export class GhlApiError extends Error {
  status: number;
  body: string;
  constructor(status: number, method: string, path: string, body: string) {
    super(`HighLevel ${method} ${path} failed with ${status}`);
    this.name = "GhlApiError";
    this.status = status;
    this.body = body.slice(0, 500);
  }
}

export class GhlRateLimitError extends GhlApiError {
  constructor(method: string, path: string, body: string) {
    super(429, method, path, body);
    this.name = "GhlRateLimitError";
  }
}

export interface ClientDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

interface RequestOptions {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  version?: string;
  /** Safe to retry on 5xx. */
  idempotent?: boolean;
}

type Json = Record<string, unknown>;

function asContact(raw: unknown): GhlContact {
  const c = (raw ?? {}) as Json;
  const tags = Array.isArray(c["tags"])
    ? (c["tags"] as unknown[]).filter((t): t is string => typeof t === "string")
    : [];
  const customFields = Array.isArray(c["customFields"])
    ? (c["customFields"] as Json[]).map((f) => ({
        id: String(f["id"] ?? ""),
        value: f["value"] ?? f["fieldValue"],
      }))
    : [];
  return {
    id: String(c["id"] ?? ""),
    firstName: typeof c["firstName"] === "string" ? c["firstName"] : undefined,
    lastName: typeof c["lastName"] === "string" ? c["lastName"] : undefined,
    email: typeof c["email"] === "string" ? c["email"] : undefined,
    phone: typeof c["phone"] === "string" ? c["phone"] : undefined,
    postalCode: typeof c["postalCode"] === "string" ? c["postalCode"] : undefined,
    assignedTo: typeof c["assignedTo"] === "string" ? c["assignedTo"] : null,
    tags,
    customFields,
    dateAdded: typeof c["dateAdded"] === "string" ? c["dateAdded"] : undefined,
  };
}

/**
 * Thin HighLevel API client. Works with a Private Integration token or an OAuth access token,
 * because both are sent as a Bearer token. Every write is scoped to config.locationId.
 */
export class GhlClient implements GhlApi {
  readonly limiter = new RateLimiter();
  private fieldMap?: FieldMap;
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(
    private readonly config: GhlConfig,
    deps: ClientDeps = {},
  ) {
    assertLocationAllowed(config.locationId, config.allowedLocationIds, config.blockedLocationIds);
    this.fetchFn = deps.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = deps.now ?? (() => Date.now());
  }

  async request<T = Json>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const url = new URL(this.config.baseUrl + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.token}`,
      Version: opts.version ?? this.config.apiVersion,
      Accept: "application/json",
    };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";

    let attempt = 0;
    for (;;) {
      const wait = this.limiter.waitBeforeNext(this.now());
      if (wait > 0) await this.sleep(wait);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);
      let res: Response;
      try {
        res = await this.fetchFn(url.toString(), {
          method,
          headers,
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
          signal: controller.signal,
        });
      } catch (err) {
        // Timeouts and network errors happen (one aborted a seed write in the live run). Retry only
        // calls that are safe to repeat, and report the rest as a typed error.
        clearTimeout(timer);
        if (opts.idempotent && attempt < this.config.maxRetries) {
          attempt++;
          await this.sleep(500 * attempt);
          continue;
        }
        const reason = err instanceof Error ? err.message : String(err);
        throw new GhlApiError(0, method, path, `Request failed or timed out: ${reason}`);
      } finally {
        clearTimeout(timer);
      }
      this.limiter.observe(res.headers, this.now());

      if (res.ok) {
        if (res.status === 204) return {} as T;
        const text = await res.text();
        return (text ? JSON.parse(text) : {}) as T;
      }

      const text = await res.text();
      if (res.status === 429) {
        // Docs: if the daily budget is spent wait X-RateLimit-Daily-Reset, otherwise wait 10 seconds.
        // A Worker cannot sit out a daily reset, so surface that case.
        if (this.limiter.dailyExhausted()) throw new GhlRateLimitError(method, path, text);
        if (attempt >= this.config.maxRetries) throw new GhlRateLimitError(method, path, text);
        attempt++;
        await this.sleep(this.limiter.state.intervalMs);
        continue;
      }
      if (res.status >= 500 && opts.idempotent && attempt < this.config.maxRetries) {
        attempt++;
        await this.sleep(500 * attempt);
        continue;
      }
      throw new GhlApiError(res.status, method, path, text);
    }
  }

  /** POST /contacts/upsert. The location's duplicate setting decides how email and phone match. */
  async upsertContact(input: UpsertContactInput): Promise<{ contact: GhlContact; isNew: boolean }> {
    const body: Json = { locationId: this.config.locationId, ...pruned(input as Json) };
    const res = await this.request<{ contact?: unknown; new?: boolean }>("POST", "/contacts/upsert", {
      body,
      idempotent: true,
    });
    const contact = asContact(res.contact);
    if (!contact.id) throw new GhlApiError(502, "POST", "/contacts/upsert", "Response had no contact id.");
    return { contact, isNew: res.new === true };
  }

  async getContact(id: string): Promise<GhlContact> {
    const res = await this.request<{ contact?: unknown }>("GET", `/contacts/${encodeURIComponent(id)}`, {
      idempotent: true,
    });
    return asContact(res.contact);
  }

  async updateContact(id: string, input: UpdateContactInput): Promise<void> {
    await this.request("PUT", `/contacts/${encodeURIComponent(id)}`, {
      body: pruned(input as Json),
      idempotent: true,
    });
  }

  async deleteContact(id: string): Promise<void> {
    await this.request("DELETE", `/contacts/${encodeURIComponent(id)}`, { idempotent: true });
  }

  async addTags(id: string, tags: string[]): Promise<void> {
    if (tags.length === 0) return;
    await this.request("POST", `/contacts/${encodeURIComponent(id)}/tags`, {
      body: { tags },
      idempotent: true,
    });
  }

  async removeTags(id: string, tags: string[]): Promise<void> {
    if (tags.length === 0) return;
    await this.request("DELETE", `/contacts/${encodeURIComponent(id)}/tags`, {
      body: { tags },
      idempotent: true,
    });
  }

  async searchContacts(input: SearchContactsInput): Promise<SearchContactsResult> {
    const body: Json = {
      locationId: this.config.locationId,
      pageLimit: input.pageLimit,
      filters: input.filters,
      ...(input.searchAfter && input.searchAfter.length ? { searchAfter: input.searchAfter } : {}),
    };
    const res = await this.request<{ contacts?: unknown[]; total?: number }>("POST", "/contacts/search", {
      body,
      idempotent: true,
    });
    const raw = (res.contacts ?? []) as Json[];
    const contacts = raw.map(asContact);
    const last = raw[raw.length - 1];
    const cursor =
      last && Array.isArray(last["searchAfter"]) ? (last["searchAfter"] as (string | number)[]) : undefined;
    return { contacts, total: res.total, nextCursor: raw.length >= input.pageLimit ? cursor : undefined };
  }

  async createTask(contactId: string, task: TaskInput): Promise<void> {
    await this.request("POST", `/contacts/${encodeURIComponent(contactId)}/tasks`, {
      body: pruned({ ...task, completed: false } as Json),
    });
  }

  /**
   * Lists users in the location. Used to map roster agents to HighLevel user ids.
   * Live finding: `/users/search` requires a companyId (a location level token has none), while
   * `GET /users/?locationId=` works without it. So the search endpoint is used only when
   * GHL_COMPANY_ID is set. Users without access to the location are not listed.
   */
  async searchUsers(): Promise<{ id: string; name: string; email?: string }[]> {
    const res = this.config.companyId
      ? await this.request<{ users?: Json[] }>("GET", "/users/search", {
          query: { companyId: this.config.companyId, locationId: this.config.locationId },
          version: this.config.usersApiVersion,
          idempotent: true,
        })
      : await this.request<{ users?: Json[] }>("GET", "/users/", {
          query: { locationId: this.config.locationId },
          idempotent: true,
        });
    return (res.users ?? []).map((u) => ({
      id: String(u["id"] ?? ""),
      name: String(u["name"] ?? `${u["firstName"] ?? ""} ${u["lastName"] ?? ""}`.trim()),
      email: typeof u["email"] === "string" ? u["email"] : undefined,
    }));
  }

  /** Resolves the ids of the STL custom fields. Cached for the life of the client. */
  async getFieldMap(): Promise<FieldMap> {
    if (this.fieldMap) return this.fieldMap;
    const res = await this.request<{ customFields?: Json[] }>(
      "GET",
      `/locations/${encodeURIComponent(this.config.locationId)}/customFields`,
      { query: { model: "contact" }, idempotent: true },
    );
    const map: FieldMap = {};
    for (const f of res.customFields ?? []) {
      const fieldKey = String(f["fieldKey"] ?? "").replace(/^contact\./, "");
      const id = String(f["id"] ?? "");
      for (const def of STL_FIELDS) {
        if (fieldKey === expectedFieldKey(def.key) || String(f["name"] ?? "") === def.name) map[def.key] = id;
      }
    }
    this.fieldMap = map;
    return map;
  }

  /** Creates any missing STL custom fields. Returns the names it created. */
  async ensureCustomFields(): Promise<string[]> {
    this.fieldMap = undefined;
    const existing = await this.getFieldMap();
    const created: string[] = [];
    for (const def of STL_FIELDS) {
      if (existing[def.key]) continue;
      await this.request("POST", `/locations/${encodeURIComponent(this.config.locationId)}/customFields`, {
        body: { name: def.name, dataType: def.dataType, model: "contact" },
      });
      created.push(def.name);
    }
    this.fieldMap = undefined;
    return created;
  }
}

function pruned(obj: Json): Json {
  const out: Json = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out;
}
