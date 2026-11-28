import { STL_FIELDS } from "../fields.ts";
import { GhlApiError } from "../ghl/client.ts";
import type {
  FieldMap,
  GhlApi,
  GhlContact,
  SearchContactsInput,
  SearchContactsResult,
  TaskInput,
  UpdateContactInput,
  UpsertContactInput,
} from "../ghl/api.ts";

export interface FakeTask extends TaskInput {
  contactId: string;
}

/**
 * In memory stand in for HighLevel. Mirrors the documented behavior the service relies on:
 * upsert matches by email then phone, tags are additive, search supports `tags eq` with paging.
 * Tests use it so nothing ever calls a live HighLevel account.
 */
export class FakeGhl implements GhlApi {
  contacts = new Map<string, GhlContact>();
  tasks: FakeTask[] = [];
  calls: string[] = [];
  private seq = 0;
  readonly fieldMap: FieldMap = Object.fromEntries(STL_FIELDS.map((f) => [f.key, `fld_${f.key}`]));
  private failures = new Map<string, Error>();
  /** When set, assigning a user outside this set fails like HighLevel does (400, confirmed live). */
  validUserIds?: Set<string>;

  constructor(private readonly clock: () => Date = () => new Date()) {}

  /** The next call to this method throws. Used to test partial failure handling. */
  failNext(method: keyof GhlApi, error = new Error(`fake ${method} failure`)): void {
    this.failures.set(method, error);
  }

  private enter(method: keyof GhlApi): void {
    this.calls.push(method);
    const err = this.failures.get(method);
    if (err) {
      this.failures.delete(method);
      throw err;
    }
  }

  private clone(c: GhlContact): GhlContact {
    return { ...c, tags: [...c.tags], customFields: c.customFields.map((f) => ({ ...f })) };
  }

  async upsertContact(input: UpsertContactInput): Promise<{ contact: GhlContact; isNew: boolean }> {
    this.enter("upsertContact");
    const existing = [...this.contacts.values()].find(
      (c) => (input.email && c.email === input.email) || (input.phone && c.phone === input.phone),
    );
    if (existing) {
      existing.firstName = input.firstName ?? existing.firstName;
      existing.lastName = input.lastName ?? existing.lastName;
      existing.email ??= input.email;
      existing.phone ??= input.phone;
      existing.postalCode = input.postalCode ?? existing.postalCode;
      return { contact: this.clone(existing), isNew: false };
    }
    const contact: GhlContact = {
      id: `c_${++this.seq}`,
      firstName: input.firstName,
      lastName: input.lastName,
      email: input.email,
      phone: input.phone,
      postalCode: input.postalCode,
      assignedTo: null,
      tags: [],
      customFields: [],
      dateAdded: this.clock().toISOString(),
    };
    this.contacts.set(contact.id, contact);
    return { contact: this.clone(contact), isNew: true };
  }

  async getContact(id: string): Promise<GhlContact> {
    this.enter("getContact");
    const c = this.contacts.get(id);
    if (!c) throw new Error(`contact ${id} not found`);
    return this.clone(c);
  }

  async updateContact(id: string, input: UpdateContactInput): Promise<void> {
    this.enter("updateContact");
    const c = this.contacts.get(id);
    if (!c) throw new Error(`contact ${id} not found`);
    if (input.assignedTo !== undefined) {
      if (this.validUserIds && !this.validUserIds.has(input.assignedTo)) {
        throw new GhlApiError(
          400,
          "PUT",
          `/contacts/${id}`,
          `{"message":"User ${input.assignedTo} does not exist in this location."}`,
        );
      }
      c.assignedTo = input.assignedTo;
    }
    for (const f of input.customFields ?? []) {
      const hit = c.customFields.find((x) => x.id === f.id);
      if (hit) hit.value = f.fieldValue;
      else c.customFields.push({ id: f.id, value: f.fieldValue });
    }
  }

  async addTags(id: string, tags: string[]): Promise<void> {
    this.enter("addTags");
    const c = this.contacts.get(id);
    if (!c) throw new Error(`contact ${id} not found`);
    for (const t of tags) if (!c.tags.includes(t)) c.tags.push(t);
  }

  async removeTags(id: string, tags: string[]): Promise<void> {
    this.enter("removeTags");
    const c = this.contacts.get(id);
    if (!c) throw new Error(`contact ${id} not found`);
    c.tags = c.tags.filter((t) => !tags.includes(t));
  }

  async searchContacts(input: SearchContactsInput): Promise<SearchContactsResult> {
    this.enter("searchContacts");
    let list = [...this.contacts.values()];
    for (const f of input.filters) {
      if (f["field"] === "tags" && f["operator"] === "eq") {
        list = list.filter((c) => c.tags.includes(String(f["value"])));
      }
    }
    const start = typeof input.searchAfter?.[0] === "number" ? input.searchAfter[0] : 0;
    const page = list.slice(start, start + input.pageLimit);
    const next = start + input.pageLimit;
    return {
      contacts: page.map((c) => this.clone(c)),
      total: list.length,
      nextCursor: next < list.length ? [next] : undefined,
    };
  }

  async deleteContact(id: string): Promise<void> {
    this.enter("deleteContact");
    if (!this.contacts.delete(id)) throw new Error(`contact ${id} not found`);
  }

  async createTask(contactId: string, task: TaskInput): Promise<void> {
    this.enter("createTask");
    this.tasks.push({ contactId, ...task });
  }

  async getFieldMap(): Promise<FieldMap> {
    this.enter("getFieldMap");
    return { ...this.fieldMap };
  }

  /** Read a custom field by short key. */
  field(id: string, key: string): unknown {
    const c = this.contacts.get(id);
    return c?.customFields.find((f) => f.id === this.fieldMap[key])?.value;
  }
}
