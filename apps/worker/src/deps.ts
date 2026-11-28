import {
  DEFAULT_SETTINGS,
  GhlClient,
  KvRotationStore,
  MemoryRotationStore,
  RoundRobin,
  loadGhlConfig,
  type Agent,
  type CoreDeps,
  type GhlApi,
  type RotationStore,
  type RoutingRule,
  type SpeedSettings,
} from "@sooner/core";
import agentsDefault from "../../../config/agents.json" with { type: "json" };
import rulesDefault from "../../../config/routing-rules.json" with { type: "json" };
import settingsDefault from "../../../config/settings.json" with { type: "json" };
import type { Env } from "./env.ts";

const memoryStore = new MemoryRotationStore();

function parseJson<T>(raw: string | undefined, fallback: T, label: string): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`${label} is not valid JSON.`);
  }
}

function positive(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function loadSettings(env: Env): SpeedSettings {
  const base = { ...DEFAULT_SETTINGS, ...(settingsDefault as Partial<SpeedSettings>) };
  return {
    ...base,
    escalationMinutes: positive(env.ESCALATION_MINUTES, base.escalationMinutes),
    fastResponseMinutes: positive(env.FAST_RESPONSE_MINUTES, base.fastResponseMinutes),
  };
}

/** Settings, rules and agents. Needs no HighLevel credentials, so the sample dashboard can use it. */
export function loadStaticConfig(env: Env): {
  settings: SpeedSettings;
  rules: RoutingRule[];
  agents: Agent[];
} {
  return {
    settings: loadSettings(env),
    rules: parseJson<RoutingRule[]>(
      env.ROUTING_RULES_JSON,
      rulesDefault as RoutingRule[],
      "ROUTING_RULES_JSON",
    ),
    agents: parseJson<Agent[]>(env.AGENTS_JSON, agentsDefault as Agent[], "AGENTS_JSON"),
  };
}

/** Builds service dependencies. `ghl` can be injected so tests never touch the network. */
export function buildDeps(
  env: Env,
  overrides: { ghl?: GhlApi; store?: RotationStore; now?: () => Date } = {},
): CoreDeps {
  const config = loadGhlConfig(env as Record<string, unknown>);
  const ghl = overrides.ghl ?? new GhlClient(config);
  const store: RotationStore =
    overrides.store ?? (env.ROTATION ? new KvRotationStore(env.ROTATION) : memoryStore);
  return {
    ghl,
    ...loadStaticConfig(env),
    rotation: new RoundRobin(store),
    now: overrides.now ?? (() => new Date()),
    sampleTag: config.sampleTag,
    log: (event, data) => console.log(JSON.stringify({ event, ...data })),
  };
}
