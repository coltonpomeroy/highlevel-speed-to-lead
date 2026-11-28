import type { FieldMap, GhlContact } from "./ghl/api.ts";

/** Custom fields the service writes. Create them once in the demo location (see docs/setup.md). */
export const STL_FIELDS = [
  { key: "inbound_at", name: "STL Inbound At", dataType: "TEXT" },
  { key: "first_response_at", name: "STL First Response At", dataType: "TEXT" },
  { key: "minutes_to_respond", name: "STL Minutes To Respond", dataType: "NUMERICAL" },
  { key: "lead_channel", name: "STL Lead Channel", dataType: "TEXT" },
  { key: "lead_intent", name: "STL Lead Intent", dataType: "TEXT" },
  { key: "routing_rule", name: "STL Routing Rule", dataType: "TEXT" },
  { key: "routing_team", name: "STL Routing Team", dataType: "TEXT" },
  { key: "agent_id", name: "STL Agent", dataType: "TEXT" },
  { key: "escalated_at", name: "STL Escalated At", dataType: "TEXT" },
] as const;

export type StlFieldKey = (typeof STL_FIELDS)[number]["key"];

/** HighLevel derives a field key from the name, "STL Inbound At" becomes "contact.stl_inbound_at". */
export function expectedFieldKey(key: StlFieldKey): string {
  return `stl_${key}`;
}

export type FieldValues = Partial<Record<StlFieldKey, string | number | undefined>>;

export function buildFieldValues(
  map: FieldMap,
  values: FieldValues,
): { id: string; fieldValue: string | number }[] {
  const out: { id: string; fieldValue: string | number }[] = [];
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    const id = map[key];
    if (!id)
      throw new Error(`Custom field "${key}" is missing in the location. Run the seed with --ensure-fields.`);
    out.push({ id, fieldValue: value });
  }
  return out;
}

export function readField(contact: GhlContact, map: FieldMap, key: StlFieldKey): string | undefined {
  const id = map[key];
  if (!id) return undefined;
  const hit = contact.customFields.find((f) => f.id === id);
  if (hit?.value === undefined || hit.value === null || hit.value === "") return undefined;
  return String(hit.value);
}
