import type { Agent, NormalizedLead, RoutingRule, SpeedSettings } from "./types.ts";

export interface RouteResult {
  ruleId: string | null;
  team: string | null;
  candidates: Agent[];
  /** True when no rule matched or the matched team had no active agents. */
  usedFallback: boolean;
}

export function ruleMatches(rule: RoutingRule, lead: NormalizedLead): boolean {
  if (rule.active === false) return false;
  if (rule.channels?.length && !rule.channels.includes(lead.channel)) return false;
  if (rule.intents?.length && !rule.intents.includes(lead.intent)) return false;
  if (rule.zipPrefixes?.length) {
    if (!lead.postalCode) return false;
    const zip = lead.postalCode;
    if (!rule.zipPrefixes.some((p) => zip.startsWith(p))) return false;
  }
  return true;
}

/** Rule based routing. Blank criteria match anything, lower sortOrder wins, empty team falls back. */
export function routeLead(
  lead: NormalizedLead,
  rules: RoutingRule[],
  agents: Agent[],
  settings: Pick<SpeedSettings, "routingEnabled">,
): RouteResult {
  const active = agents.filter((a) => a.active);
  if (settings.routingEnabled) {
    const ordered = [...rules].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
    const rule = ordered.find((r) => ruleMatches(r, lead));
    if (rule) {
      const team = active.filter((a) => a.team === rule.team);
      if (team.length > 0) return { ruleId: rule.id, team: rule.team, candidates: team, usedFallback: false };
      return { ruleId: rule.id, team: rule.team, candidates: active, usedFallback: true };
    }
  }
  return { ruleId: null, team: null, candidates: active, usedFallback: true };
}
