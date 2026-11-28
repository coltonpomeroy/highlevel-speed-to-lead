import type { CoreDeps } from "./context.ts";
import { buildFieldValues, readField } from "./fields.ts";
import { TAGS } from "./types.ts";

export interface OutboundEvent {
  type?: string;
  direction?: string;
  messageType?: string;
  messageTypeString?: string;
  userId?: string;
  contactId?: string;
  dateAdded?: string;
  source?: string;
}

export interface ClassifyOptions {
  /**
   * Only count messages sent by a HighLevel user. Docs show userId on call events but not on
   * every message example, so this is configurable. See docs/architecture.md.
   */
  requireUserId: boolean;
}

export interface Classification {
  counts: boolean;
  reason: string;
}

const COUNTING = new Set([
  "sms",
  "email",
  "call",
  "voicemail",
  "live_chat",
  "livechat",
  "fb",
  "ig",
  "gmb",
  "whatsapp",
]);

function normType(evt: OutboundEvent): string {
  const raw = (evt.messageTypeString ?? evt.messageType ?? "").toLowerCase().replace(/^type_/, "");
  return raw.replace(/[\s-]/g, "_");
}

/** Decides whether an OutboundMessage webhook is a human first response. */
export function classifyOutbound(
  evt: OutboundEvent,
  opts: ClassifyOptions = { requireUserId: true },
): Classification {
  if (evt.type && evt.type !== "OutboundMessage") return { counts: false, reason: "not an outbound message" };
  if (evt.direction && evt.direction !== "outbound") return { counts: false, reason: "not outbound" };
  const type = normType(evt);
  if (type === "internalcomment" || type === "internal_comment" || type === "comment") {
    return { counts: false, reason: "internal comment is not sent to the contact" };
  }
  if (!COUNTING.has(type))
    return { counts: false, reason: `message type "${type || "unknown"}" does not count` };
  if (opts.requireUserId && !evt.userId) return { counts: false, reason: "no userId, treated as automated" };
  return { counts: true, reason: "human response" };
}

export interface ResponseResult {
  recorded: boolean;
  reason?: string;
  minutes?: number;
}

export function minutesBetween(startIso: string, end: Date): number {
  const ms = end.getTime() - new Date(startIso).getTime();
  return Math.max(0, Math.round((ms / 60000) * 10) / 10);
}

/** Stamps the first response on a waiting contact. Later responses are ignored. */
export async function recordFirstResponse(
  deps: CoreDeps,
  contactId: string,
  respondedAt: Date,
): Promise<ResponseResult> {
  const contact = await deps.ghl.getContact(contactId);
  if (!contact.tags.includes(TAGS.waiting)) return { recorded: false, reason: "contact is not waiting" };
  const map = await deps.ghl.getFieldMap();
  const inbound = readField(contact, map, "inbound_at") ?? contact.dateAdded;
  if (!inbound) return { recorded: false, reason: "no inbound time on contact" };
  const minutes = minutesBetween(inbound, respondedAt);
  await deps.ghl.updateContact(contactId, {
    customFields: buildFieldValues(map, {
      first_response_at: respondedAt.toISOString(),
      minutes_to_respond: minutes,
    }),
  });
  await deps.ghl.removeTags(contactId, [TAGS.waiting]);
  await deps.ghl.addTags(contactId, [TAGS.answered]);
  deps.log?.("first_response", { contactId, minutes });
  return { recorded: true, minutes };
}
