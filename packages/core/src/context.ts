import type { GhlApi } from "./ghl/api.ts";
import type { RoundRobin } from "./rotation.ts";
import type { Agent, RoutingRule, SpeedSettings } from "./types.ts";

export interface CoreDeps {
  ghl: GhlApi;
  settings: SpeedSettings;
  rules: RoutingRule[];
  agents: Agent[];
  rotation: RoundRobin;
  now: () => Date;
  /** Added to every contact the service touches, so a reset only removes demo data. */
  sampleTag?: string;
  log?: (event: string, data?: Record<string, unknown>) => void;
}
