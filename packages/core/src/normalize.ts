import type { LeadChannel, LeadIntent, NormalizedLead } from "./types.ts";

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.trim().toLowerCase();
  return v.length <= 254 && EMAIL_RE.test(v) ? v : undefined;
}

/** US focused E.164. Returns undefined when the number is not usable. */
export function normalizePhone(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim();
  if (!raw) return undefined;
  const digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : undefined;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return undefined;
}

export function extractZip(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const matches = value.match(/\b\d{5}(?:-\d{4})?\b/g);
  const last = matches?.[matches.length - 1];
  return last ? last.slice(0, 5) : undefined;
}

export function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().replace(/\s+/g, " ").split(" ").filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0] ?? "", lastName: "" };
  return { firstName: parts[0] ?? "", lastName: parts.slice(1).join(" ") };
}

function titleCase(s: string): string {
  return s
    .split(" ")
    .map((w) => (w ? w[0]?.toUpperCase() + w.slice(1).toLowerCase() : w))
    .join(" ");
}

export function parseIntent(text: unknown): LeadIntent {
  if (typeof text !== "string") return "unknown";
  const t = text.toLowerCase();
  if (/\b(sell|seller|selling|list my|listing my|home value|what'?s my home worth)\b/.test(t)) return "sell";
  if (/\b(rent|renter|renting|lease|rental)\b/.test(t)) return "rent";
  if (/\b(invest|investor|investment|cash flow)\b/.test(t)) return "invest";
  if (/\b(buy|buyer|buying|purchase|showing|tour|schedule a visit|interested in)\b/.test(t)) return "buy";
  return "unknown";
}

function clean(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const v = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return v ? v.slice(0, max) : undefined;
}

function finish(partial: {
  channel: LeadChannel;
  intent: LeadIntent;
  name: string;
  email?: string;
  phone?: string;
  postalCode?: string;
  message?: string;
  source: string;
  sourceId?: string;
  receivedAt: string;
}): NormalizedLead {
  if (!partial.email && !partial.phone) {
    throw new ValidationError("A lead needs a valid email or phone number.");
  }
  const name = partial.name.trim() || "Unknown Lead";
  const { firstName, lastName } = splitName(name);
  return { ...partial, name, firstName, lastName };
}

function toIso(value: unknown, fallback: Date): string {
  if (typeof value === "string" || typeof value === "number") {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return fallback.toISOString();
}

export type JsonObject = Record<string, unknown>;

/** Website form. Field names follow common form builders. */
export function fromWebForm(payload: JsonObject, now: Date = new Date()): NormalizedLead {
  if (clean(payload["website_url"], 200) || clean(payload["hp"], 200)) {
    throw new ValidationError("Unable to accept this submission.");
  }
  const first = clean(payload["first_name"], 80) ?? "";
  const last = clean(payload["last_name"], 80) ?? "";
  const name = clean(payload["name"], 160) ?? `${first} ${last}`.trim();
  const message = clean(payload["message"], 1000);
  const intentField = clean(payload["intent"], 40);
  return finish({
    channel: "web_form",
    intent: intentField ? parseIntent(intentField) : parseIntent(message),
    name: titleCase(name),
    email: normalizeEmail(payload["email"]),
    phone: normalizePhone(payload["phone"]),
    postalCode: extractZip(clean(payload["zip"] ?? payload["postal_code"], 20)),
    message,
    source: clean(payload["source"], 80) ?? "Website form",
    sourceId: clean(payload["submission_id"], 100),
    receivedAt: toIso(payload["submitted_at"], now),
  });
}

/** Call tracking provider webhook. Field names are the demo's documented contract. */
export function fromCallTracking(payload: JsonObject, now: Date = new Date()): NormalizedLead {
  const campaign = clean(payload["campaign"], 120);
  return finish({
    channel: "call",
    intent: parseIntent(campaign),
    name: titleCase(clean(payload["caller_name"], 160) ?? ""),
    phone: normalizePhone(payload["caller_number"]),
    email: normalizeEmail(payload["caller_email"]),
    postalCode: extractZip(clean(payload["caller_zip"], 20)),
    message: campaign ? `Call from campaign: ${campaign}` : undefined,
    source: clean(payload["tracking_label"], 80) ?? "Call tracking",
    sourceId: clean(payload["call_id"], 100),
    receivedAt: toIso(payload["started_at"], now),
  });
}

/** A Zillow style portal lead email: headers, a blank line, then "Key: value" lines. */
export function parsePortalEmail(raw: string, now: Date = new Date()): NormalizedLead {
  if (typeof raw !== "string" || raw.length === 0) throw new ValidationError("Empty portal email.");
  const text = raw.replace(/\r\n/g, "\n");
  const split = text.indexOf("\n\n");
  const headerText = split === -1 ? text : text.slice(0, split);
  const bodyText = split === -1 ? "" : text.slice(split + 2);
  const headers = new Map<string, string>();
  for (const line of headerText.split("\n")) {
    const m = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (m && m[1]) headers.set(m[1].toLowerCase(), (m[2] ?? "").trim());
  }
  const fields = new Map<string, string>();
  for (const line of bodyText.split("\n")) {
    const m = /^([A-Za-z ]{2,30}):\s*(.+)$/.exec(line);
    if (m && m[1]) fields.set(m[1].trim().toLowerCase(), (m[2] ?? "").trim());
  }
  const subject = headers.get("subject") ?? "";
  const message = fields.get("message");
  const property = fields.get("property");
  return finish({
    channel: "portal",
    intent: parseIntent(`${subject} ${message ?? ""}`),
    name: titleCase(clean(fields.get("name"), 160) ?? ""),
    email: normalizeEmail(fields.get("email")),
    phone: normalizePhone(fields.get("phone")),
    postalCode: extractZip(property) ?? extractZip(subject) ?? extractZip(fields.get("zip")),
    message: clean(message, 1000),
    source: clean(headers.get("x-portal-name"), 80) ?? "Listing portal",
    sourceId: clean(headers.get("message-id"), 200),
    receivedAt: toIso(headers.get("date"), now),
  });
}

/** Key used to dedupe: email first, then phone. */
export function dedupeKeys(lead: Pick<NormalizedLead, "email" | "phone">): string[] {
  const keys: string[] = [];
  if (lead.email) keys.push(`e:${lead.email}`);
  if (lead.phone) keys.push(`p:${lead.phone}`);
  return keys;
}

/**
 * Merge leads that share an email or a phone number. Keeps the earliest receivedAt (the clock
 * starts at first contact), fills gaps from later duplicates, and keeps the first source.
 */
export function dedupeLeads(leads: NormalizedLead[]): NormalizedLead[] {
  // Union-find so a later lead can bridge two earlier groups (one email only, one phone only).
  const parent = leads.map((_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r] as number;
    while (parent[i] !== r) {
      const next = parent[i] as number;
      parent[i] = r;
      i = next;
    }
    return r;
  };
  const seen = new Map<string, number>();
  leads.forEach((lead, i) => {
    for (const k of dedupeKeys(lead)) {
      const other = seen.get(k);
      if (other === undefined) seen.set(k, i);
      else parent[find(i)] = find(other);
    }
  });
  const byRoot = new Map<number, NormalizedLead[]>();
  leads.forEach((lead, i) => {
    const r = find(i);
    const list = byRoot.get(r);
    if (list) list.push(lead);
    else byRoot.set(r, [lead]);
  });
  const groups = [...byRoot.values()];
  return groups.map((g) => {
    const sorted = [...g].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    const first = sorted[0] as NormalizedLead;
    const merged: NormalizedLead = { ...first };
    for (const other of sorted.slice(1)) {
      merged.email ??= other.email;
      merged.phone ??= other.phone;
      merged.postalCode ??= other.postalCode;
      merged.message ??= other.message;
      if (merged.intent === "unknown") merged.intent = other.intent;
    }
    return merged;
  });
}
