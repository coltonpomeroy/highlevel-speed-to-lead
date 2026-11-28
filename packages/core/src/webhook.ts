import type { CoreDeps } from "./context.ts";
import { startTracking, type LeadResult } from "./pipeline.ts";
import { classifyOutbound, recordFirstResponse, type ClassifyOptions, type OutboundEvent } from "./timer.ts";
import { TAGS, type LeadChannel, type NormalizedLead } from "./types.ts";

export interface GhlWebhookEvent extends OutboundEvent {
  type?: string;
  webhookId?: string;
  locationId?: string;
  body?: string;
  from?: string;
  to?: string;
  conversationId?: string;
}

export interface WebhookResult {
  handled: boolean;
  detail: string;
  lead?: LeadResult;
}

/** Handles the two webhook events the service needs: OutboundMessage and InboundMessage. */
export async function handleGhlWebhook(
  deps: CoreDeps,
  evt: GhlWebhookEvent,
  opts: ClassifyOptions,
): Promise<WebhookResult> {
  if (evt.type === "OutboundMessage") {
    const c = classifyOutbound(evt, opts);
    if (!c.counts) return { handled: false, detail: c.reason };
    if (!evt.contactId) return { handled: false, detail: "no contactId" };
    const at = evt.dateAdded ? new Date(evt.dateAdded) : deps.now();
    const res = await recordFirstResponse(deps, evt.contactId, Number.isNaN(at.getTime()) ? deps.now() : at);
    return {
      handled: res.recorded,
      detail: res.recorded ? `first response after ${res.minutes} min` : (res.reason ?? "ignored"),
    };
  }

  if (evt.type === "InboundMessage") {
    if (!evt.contactId) return { handled: false, detail: "no contactId" };
    const contact = await deps.ghl.getContact(evt.contactId);
    const tracked = [TAGS.waiting, TAGS.answered, TAGS.escalated].some((t) => contact.tags.includes(t));
    if (tracked) return { handled: false, detail: "contact already tracked" };
    const type = (evt.messageTypeString ?? evt.messageType ?? "").toLowerCase();
    const channel: LeadChannel = type.includes("call") || type.includes("voicemail") ? "call" : "web_form";
    const name = [contact.firstName, contact.lastName].filter(Boolean).join(" ") || "Unknown Lead";
    const at = evt.dateAdded ? new Date(evt.dateAdded) : deps.now();
    const lead: NormalizedLead = {
      channel,
      intent: "unknown",
      firstName: contact.firstName ?? "",
      lastName: contact.lastName ?? "",
      name,
      email: contact.email,
      phone: contact.phone,
      postalCode: contact.postalCode,
      source: channel === "call" ? "HighLevel inbound call" : "HighLevel inbound message",
      receivedAt: (Number.isNaN(at.getTime()) ? deps.now() : at).toISOString(),
    };
    const res = await startTracking(deps, contact, lead, false);
    return { handled: true, detail: `tracking started, ${res.outcome}`, lead: res };
  }

  return { handled: false, detail: `event ${evt.type ?? "unknown"} ignored` };
}
