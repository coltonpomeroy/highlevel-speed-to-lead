import type { CoreDeps } from "./context.ts";
import { buildFieldValues, type FieldValues } from "./fields.ts";
import type { GhlContact } from "./ghl/api.ts";
import { routeLead } from "./routing.ts";
import { TAGS, type NormalizedLead } from "./types.ts";

export type LeadOutcome = "assigned" | "unassigned" | "repeat";

export interface LeadResult {
  outcome: LeadOutcome;
  contactId: string;
  isNewContact: boolean;
  agentId?: string;
  assignedTo?: string;
  team?: string | null;
  ruleId?: string | null;
  usedFallback?: boolean;
}

/**
 * Upsert the contact, then start tracking. A repeat inquiry from someone who is still waiting
 * keeps the original clock and assignment instead of resetting it.
 */
export async function processLead(deps: CoreDeps, lead: NormalizedLead): Promise<LeadResult> {
  const { contact, isNew } = await deps.ghl.upsertContact({
    firstName: lead.firstName,
    lastName: lead.lastName,
    name: lead.name,
    email: lead.email,
    phone: lead.phone,
    postalCode: lead.postalCode,
    source: lead.source,
  });

  if (!isNew && contact.tags.includes(TAGS.waiting)) {
    await deps.ghl.addTags(contact.id, [TAGS.repeat]);
    deps.log?.("lead_repeat", { contactId: contact.id });
    return {
      outcome: "repeat",
      contactId: contact.id,
      isNewContact: false,
      assignedTo: contact.assignedTo ?? undefined,
    };
  }
  return startTracking(deps, contact, lead, isNew);
}

/** Route, assign and start the response clock for a contact that already exists in HighLevel. */
export async function startTracking(
  deps: CoreDeps,
  contact: GhlContact,
  lead: NormalizedLead,
  isNewContact: boolean,
): Promise<LeadResult> {
  const fieldMap = await deps.ghl.getFieldMap();
  const route = routeLead(lead, deps.rules, deps.agents, deps.settings);
  const agent = await deps.rotation.next(route.candidates);

  const values: FieldValues = {
    inbound_at: lead.receivedAt,
    lead_channel: lead.channel,
    lead_intent: lead.intent,
    routing_rule: route.ruleId ?? "none",
    routing_team: route.team ?? "none",
    agent_id: agent?.id ?? "unassigned",
    // Clear state from an earlier cycle so a returning contact starts clean.
    first_response_at: "",
    escalated_at: "",
  };
  const fields = buildFieldValues(fieldMap, { ...values });
  // buildFieldValues skips undefined only, so empty strings do clear old values.
  await deps.ghl.updateContact(contact.id, {
    ...(agent?.userId ? { assignedTo: agent.userId } : {}),
    customFields: fields,
  });

  const add = [TAGS.waiting, `lead-${lead.channel}`, `intent-${lead.intent}`];
  if (!agent) add.push(TAGS.unassigned);
  if (deps.sampleTag) add.push(deps.sampleTag);
  const stale = [TAGS.answered, TAGS.escalated, TAGS.repeat].filter((t) => contact.tags.includes(t));
  if (stale.length) await deps.ghl.removeTags(contact.id, stale);
  await deps.ghl.addTags(contact.id, add);

  deps.log?.("lead_assigned", { contactId: contact.id, agent: agent?.id, rule: route.ruleId });
  return {
    outcome: agent ? "assigned" : "unassigned",
    contactId: contact.id,
    isNewContact,
    agentId: agent?.id,
    assignedTo: agent?.userId ?? undefined,
    team: route.team,
    ruleId: route.ruleId,
    usedFallback: route.usedFallback,
  };
}
