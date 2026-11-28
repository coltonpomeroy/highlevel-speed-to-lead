import { normalizePhone } from "./normalize.ts";
import type { LeadChannel, LeadIntent, NormalizedLead } from "./types.ts";

/** Everything here is fictional: reserved example.com emails and 555-01xx phone numbers. */
export interface SeedLead {
  lead: NormalizedLead;
  /** Minutes until a human responded. Null means nobody has responded yet. */
  respondedAfterMinutes: number | null;
}

const FIRST = [
  "Jordan",
  "Taylor",
  "Morgan",
  "Riley",
  "Quinn",
  "Parker",
  "Reese",
  "Sawyer",
  "Hayden",
  "Rowan",
  "Skyler",
  "Devon",
];
const LAST = [
  "Testwell",
  "Mockridge",
  "Samplestone",
  "Demoson",
  "Placeholder",
  "Fakeman",
  "Exampleton",
  "Dummerfield",
];
const ZIPS = ["73116", "73120", "73118", "73112", "73142", "73013", "73162", "73099"];
const AREA = ["405", "918", "580"];

/** Small deterministic PRNG so the seed is the same on every run. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rand: () => number, items: readonly T[]): T {
  return items[Math.floor(rand() * items.length)] as T;
}

function weighted<T>(rand: () => number, table: [T, number][]): T {
  const total = table.reduce((s, [, w]) => s + w, 0);
  let r = rand() * total;
  for (const [v, w] of table) {
    r -= w;
    if (r <= 0) return v;
  }
  return (table[table.length - 1] as [T, number])[0];
}

export interface SeedOptions {
  count?: number;
  seed?: number;
  /** Reference time. Leads are spread over the 14 days before it. */
  now: Date;
  escalationMinutes?: number;
}

/**
 * Builds fictional leads for the "Red River Sample Realty" demo. The newest few are still waiting
 * so the dashboard and escalation have something to show.
 */
export function generateSeed(opts: SeedOptions): SeedLead[] {
  const count = opts.count ?? 100;
  const rand = mulberry32(opts.seed ?? 20261128);
  const out: SeedLead[] = [];
  const recentWaiting = Math.min(8, Math.floor(count / 10));

  for (let i = 0; i < count; i++) {
    const isRecent = i >= count - recentWaiting;
    const ageMinutes = isRecent
      ? 3 + Math.floor(rand() * 40) + (count - 1 - i) * 3
      : 180 + Math.floor(rand() * 14 * 24 * 60);
    const received = new Date(opts.now.getTime() - ageMinutes * 60000);
    const channel = weighted<LeadChannel>(rand, [
      ["web_form", 40],
      ["portal", 35],
      ["call", 20],
      ["referral", 5],
    ]);
    const intent = weighted<LeadIntent>(rand, [
      ["buy", 50],
      ["sell", 20],
      ["rent", 15],
      ["invest", 5],
      ["unknown", 10],
    ]);
    const first = pick(rand, FIRST);
    const last = pick(rand, LAST);
    const n = String(i + 1).padStart(3, "0");
    const phone = normalizePhone(`${AREA[i % AREA.length]}-555-01${String(i % 100).padStart(2, "0")}`);
    const sourceByChannel: Record<LeadChannel, string> = {
      web_form: "Sample website form",
      portal: "Sample Homes portal",
      call: "Sample call tracking",
      referral: "Sample referral",
      open_house: "Sample open house",
    };

    let responded: number | null;
    if (isRecent) {
      // Newest leads: about half are still waiting, the rest answered quickly.
      responded = rand() < 0.5 ? null : Math.min(ageMinutes - 1, 1 + Math.floor(rand() * 4));
    } else {
      responded = weighted<number>(rand, [
        [0.5 + rand() * 4.5, 55],
        [5 + rand() * 25, 25],
        [30 + rand() * 210, 12],
        [-1, 8],
      ]);
      if (responded < 0) responded = 45 + rand() * 300;
      responded = Math.round(responded * 10) / 10;
    }

    out.push({
      lead: {
        channel,
        intent,
        firstName: first,
        lastName: `${last} ${n}`,
        name: `${first} ${last} ${n}`,
        email: `sample.lead.${n}@example.com`,
        phone,
        postalCode: pick(rand, ZIPS),
        source: sourceByChannel[channel],
        sourceId: `seed-${n}`,
        receivedAt: received.toISOString(),
      },
      respondedAfterMinutes: responded,
    });
  }
  return out;
}

export function summarize(seed: SeedLead[], escalationMinutes: number, now: Date) {
  const waiting = seed.filter((s) => s.respondedAfterMinutes === null);
  const escalated = waiting.filter(
    (s) => (now.getTime() - new Date(s.lead.receivedAt).getTime()) / 60000 >= escalationMinutes,
  );
  return {
    total: seed.length,
    answered: seed.length - waiting.length,
    waiting: waiting.length,
    escalated: escalated.length,
  };
}
