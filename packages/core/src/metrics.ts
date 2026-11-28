export interface ResponseRecord {
  contactId: string;
  agentId: string;
  source: string;
  inboundAt: string;
  firstResponseAt?: string | null;
  escalated?: boolean;
  /** Display name. Optional, and left out of public payloads. */
  name?: string;
}

export interface Breakdown {
  key: string;
  total: number;
  answered: number;
  waiting: number;
  medianMinutes: number | null;
  averageMinutes: number | null;
  percentFast: number | null;
}

export interface Metrics extends Breakdown {
  byAgent: Breakdown[];
  bySource: Breakdown[];
  waitingNow: { contactId: string; name?: string; agentId: string; source: string; minutesWaiting: number }[];
}

function minutes(r: ResponseRecord): number | null {
  if (!r.firstResponseAt) return null;
  const ms = new Date(r.firstResponseAt).getTime() - new Date(r.inboundAt).getTime();
  return Number.isFinite(ms) ? Math.max(0, ms / 60000) : null;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

function breakdown(key: string, records: ResponseRecord[], fastMinutes: number): Breakdown {
  const times = records.map(minutes).filter((m): m is number => m !== null);
  const med = median(times);
  return {
    key,
    total: records.length,
    answered: times.length,
    waiting: records.length - times.length,
    medianMinutes: med === null ? null : round1(med),
    averageMinutes: times.length ? round1(times.reduce((a, b) => a + b, 0) / times.length) : null,
    // Percent of answered leads that were answered within the fast target.
    percentFast: times.length
      ? Math.round((times.filter((m) => m <= fastMinutes).length / times.length) * 100)
      : null,
  };
}

function group(records: ResponseRecord[], pick: (r: ResponseRecord) => string, fast: number): Breakdown[] {
  const map = new Map<string, ResponseRecord[]>();
  for (const r of records) {
    const k = pick(r);
    map.set(k, [...(map.get(k) ?? []), r]);
  }
  return [...map.entries()]
    .map(([k, rs]) => breakdown(k, rs, fast))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** Same math as the Salesforce demo dashboard: median, average, percent answered fast, by agent and source. */
export function computeMetrics(records: ResponseRecord[], fastMinutes: number, now: Date): Metrics {
  const all = breakdown("all", records, fastMinutes);
  const waitingNow = records
    .filter((r) => !r.firstResponseAt)
    .map((r) => ({
      contactId: r.contactId,
      ...(r.name ? { name: r.name } : {}),
      agentId: r.agentId,
      source: r.source,
      minutesWaiting: round1(Math.max(0, (now.getTime() - new Date(r.inboundAt).getTime()) / 60000)),
    }))
    .sort((a, b) => b.minutesWaiting - a.minutesWaiting);
  return {
    ...all,
    byAgent: group(records, (r) => r.agentId, fastMinutes),
    bySource: group(records, (r) => r.source, fastMinutes),
    waitingNow,
  };
}
