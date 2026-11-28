import type { CoreDeps } from "./context.ts";
import { readField } from "./fields.ts";
import type { GhlContact } from "./ghl/api.ts";
import { computeMetrics, type Metrics, type ResponseRecord } from "./metrics.ts";
import { generateSeed } from "./sample-data.ts";
import { routeLead } from "./routing.ts";
import { MemoryRotationStore, RoundRobin } from "./rotation.ts";
import { TAGS, type Agent, type RoutingRule, type SpeedSettings } from "./types.ts";

export const DEFAULT_WINDOW_DAYS = 14;
export const MAX_WINDOW_DAYS = 90;
const PAGE_LIMIT = 100;
const MAX_PAGES = 20;

export interface DashboardPayload {
  generatedAt: string;
  windowDays: number;
  source: "highlevel" | "sample";
  fastResponseMinutes: number;
  escalationMinutes: number;
  /** Display names by agent id. Ids come from the contact's STL Agent field. */
  agentNames: Record<string, string>;
  metrics: Metrics;
  /** Waiting leads that are past the escalation threshold. */
  overdue: number;
  /** True when the page limit cut the data short. */
  truncated: boolean;
}

export function clampDays(value: unknown): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1) return DEFAULT_WINDOW_DAYS;
  return Math.min(n, MAX_WINDOW_DAYS);
}

function toRecord(c: GhlContact, map: Record<string, string>): ResponseRecord | null {
  const inboundAt = readField(c, map, "inbound_at") ?? c.dateAdded;
  if (!inboundAt || Number.isNaN(new Date(inboundAt).getTime())) return null;
  const answered = c.tags.includes(TAGS.answered);
  return {
    contactId: c.id,
    agentId: readField(c, map, "agent_id") ?? "unassigned",
    source: readField(c, map, "lead_channel") ?? "unknown",
    inboundAt,
    name: [c.firstName, c.lastName].filter(Boolean).join(" ") || undefined,
    // A lead tagged answered but missing the timestamp is counted as waiting rather than guessed.
    firstResponseAt: answered ? (readField(c, map, "first_response_at") ?? null) : null,
    escalated: c.tags.includes(TAGS.escalated),
  };
}

/**
 * Reads tracked leads from HighLevel (two tag searches, so no custom report API is needed) and maps
 * them to response records. Read only.
 */
export async function collectResponseRecords(
  deps: CoreDeps,
  windowDays: number,
): Promise<{ records: ResponseRecord[]; truncated: boolean }> {
  const map = await deps.ghl.getFieldMap();
  const since = deps.now().getTime() - windowDays * 86_400_000;
  const seen = new Set<string>();
  const records: ResponseRecord[] = [];
  let truncated = false;

  for (const tag of [TAGS.waiting, TAGS.answered]) {
    let cursor: (string | number)[] | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await deps.ghl.searchContacts({
        filters: [{ field: "tags", operator: "eq", value: tag }],
        pageLimit: PAGE_LIMIT,
        searchAfter: cursor,
      });
      for (const found of res.contacts) {
        if (seen.has(found.id)) continue;
        seen.add(found.id);
        // Search results may omit custom fields, so fall back to the contact itself.
        const contact = found.customFields.length ? found : await deps.ghl.getContact(found.id);
        const rec = toRecord(contact, map);
        if (rec && new Date(rec.inboundAt).getTime() >= since) records.push(rec);
      }
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
      if (page === MAX_PAGES - 1) truncated = true;
    }
  }
  return { records, truncated };
}

function payload(
  records: ResponseRecord[],
  deps: Pick<CoreDeps, "settings" | "agents">,
  now: Date,
  windowDays: number,
  source: DashboardPayload["source"],
  truncated: boolean,
): DashboardPayload {
  const metrics = computeMetrics(records, deps.settings.fastResponseMinutes, now);
  return {
    generatedAt: now.toISOString(),
    windowDays,
    source,
    fastResponseMinutes: deps.settings.fastResponseMinutes,
    escalationMinutes: deps.settings.escalationMinutes,
    agentNames: { unassigned: "Unassigned", ...Object.fromEntries(deps.agents.map((a) => [a.id, a.name])) },
    metrics,
    overdue: metrics.waitingNow.filter((w) => w.minutesWaiting >= deps.settings.escalationMinutes).length,
    truncated,
  };
}

/**
 * Live dashboard data from HighLevel for the last `windowDays` days. Lead names are included only
 * when `includeNames` is true, so a publicly readable dashboard exposes ids and aggregates only.
 */
export async function buildDashboard(
  deps: CoreDeps,
  windowDays: number,
  options: { includeNames?: boolean } = {},
): Promise<DashboardPayload> {
  const { records, truncated } = await collectResponseRecords(deps, windowDays);
  const shown = options.includeNames === false ? records.map(({ name: _name, ...rest }) => rest) : records;
  return payload(shown, deps, deps.now(), windowDays, "highlevel", truncated);
}

/**
 * Dashboard data built from the fictional seed, with no HighLevel call. Leads are routed with the
 * real rules and round robin, so the agent and source breakdowns look like a real run.
 */
export async function buildSampleDashboard(
  config: { settings: SpeedSettings; rules: RoutingRule[]; agents: Agent[] },
  now: Date,
  windowDays: number,
): Promise<DashboardPayload> {
  const rotation = new RoundRobin(new MemoryRotationStore());
  const records: ResponseRecord[] = [];
  const since = now.getTime() - windowDays * 86_400_000;
  const seed = generateSeed({ now });
  for (const [i, item] of seed.entries()) {
    const route = routeLead(item.lead, config.rules, config.agents, config.settings);
    const agent = await rotation.next(route.candidates);
    const inbound = new Date(item.lead.receivedAt);
    if (inbound.getTime() < since) continue;
    records.push({
      contactId: `sample_${i + 1}`,
      agentId: agent?.id ?? "unassigned",
      name: item.lead.name,
      source: item.lead.channel,
      inboundAt: item.lead.receivedAt,
      firstResponseAt:
        item.respondedAfterMinutes === null
          ? null
          : new Date(inbound.getTime() + item.respondedAfterMinutes * 60_000).toISOString(),
    });
  }
  return payload(records, config, now, windowDays, "sample", false);
}
