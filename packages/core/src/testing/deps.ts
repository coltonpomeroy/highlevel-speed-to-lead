import type { CoreDeps } from "../context.ts";
import { MemoryRotationStore, RoundRobin } from "../rotation.ts";
import { DEFAULT_SETTINGS, type Agent, type NormalizedLead, type RoutingRule } from "../types.ts";
import { FakeGhl } from "./fake-ghl.ts";

export const TEST_AGENTS: Agent[] = [
  { id: "a1", name: "Avery Sample", team: "Portal Buyers", userId: "user_a1", active: true },
  { id: "a2", name: "Blake Example", team: "Portal Buyers", userId: "user_a2", active: true },
  { id: "l1", name: "Casey Demo", team: "Listings", userId: "user_l1", active: true },
  { id: "x1", name: "Finley Example", team: "Luxury", userId: "user_x1", active: true },
  { id: "x2", name: "Gray Demo", team: "Luxury", userId: null, active: false },
];

export const TEST_RULES: RoutingRule[] = [
  { id: "lux", name: "Luxury", team: "Luxury", sortOrder: 10, intents: ["buy"], zipPrefixes: ["73116"] },
  { id: "sell", name: "Sellers", team: "Listings", sortOrder: 20, intents: ["sell"] },
  {
    id: "portal",
    name: "Portal buyers",
    team: "Portal Buyers",
    sortOrder: 40,
    channels: ["portal"],
    intents: ["buy"],
  },
];

export interface TestHarness {
  deps: CoreDeps;
  ghl: FakeGhl;
  clock: { now: Date; advanceMinutes(m: number): void };
}

export function makeHarness(
  start = new Date("2026-11-28T16:00:00.000Z"),
  over: Partial<CoreDeps> = {},
): TestHarness {
  const clock = {
    now: new Date(start),
    advanceMinutes(m: number) {
      this.now = new Date(this.now.getTime() + m * 60000);
    },
  };
  const ghl = new FakeGhl(() => clock.now);
  const deps: CoreDeps = {
    ghl,
    settings: { ...DEFAULT_SETTINGS },
    rules: TEST_RULES,
    agents: TEST_AGENTS,
    rotation: new RoundRobin(new MemoryRotationStore()),
    now: () => clock.now,
    sampleTag: "sample-data",
    ...over,
  };
  return { deps, ghl, clock };
}

let n = 0;
export function makeLead(over: Partial<NormalizedLead> = {}): NormalizedLead {
  n++;
  const base: NormalizedLead = {
    channel: "web_form",
    intent: "unknown",
    firstName: "Sample",
    lastName: `Lead${n}`,
    name: `Sample Lead${n}`,
    email: `sample${n}@example.com`,
    phone: `+1405555${String(1000 + n).slice(-4)}`,
    source: "Test source",
    receivedAt: "2026-11-28T16:00:00.000Z",
  };
  return { ...base, ...over };
}
