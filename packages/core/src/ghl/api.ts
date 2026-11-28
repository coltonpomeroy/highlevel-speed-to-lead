/** The slice of HighLevel the service uses. The real client and the test fake both implement it. */

export interface GhlContact {
  id: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  postalCode?: string;
  assignedTo?: string | null;
  tags: string[];
  customFields: { id: string; value?: unknown }[];
  dateAdded?: string;
}

export interface UpsertContactInput {
  firstName?: string;
  lastName?: string;
  name?: string;
  email?: string;
  phone?: string;
  postalCode?: string;
  source?: string;
}

export interface UpdateContactInput {
  assignedTo?: string;
  customFields?: { id: string; fieldValue: string | number }[];
}

export interface TaskInput {
  title: string;
  body?: string;
  dueDate: string;
  assignedTo?: string;
}

export interface SearchContactsInput {
  filters: Record<string, unknown>[];
  pageLimit: number;
  searchAfter?: (string | number)[];
}

export interface SearchContactsResult {
  contacts: GhlContact[];
  total?: number;
  /** Cursor to pass back as searchAfter. Undefined when there is no next page. */
  nextCursor?: (string | number)[];
}

/** Resolved custom field ids by short key, for example inbound_at. */
export type FieldMap = Record<string, string>;

export interface GhlApi {
  upsertContact(input: UpsertContactInput): Promise<{ contact: GhlContact; isNew: boolean }>;
  getContact(id: string): Promise<GhlContact>;
  updateContact(id: string, input: UpdateContactInput): Promise<void>;
  addTags(id: string, tags: string[]): Promise<void>;
  removeTags(id: string, tags: string[]): Promise<void>;
  searchContacts(input: SearchContactsInput): Promise<SearchContactsResult>;
  createTask(contactId: string, task: TaskInput): Promise<void>;
  deleteContact(id: string): Promise<void>;
  getFieldMap(): Promise<FieldMap>;
}
