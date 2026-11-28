import type { Agent } from "./types.ts";

/** Sequence number of each agent's most recent assignment. Higher means more recent. */
export type RotationState = Record<string, number>;

export interface RotationStore {
  load(): Promise<RotationState>;
  save(state: RotationState): Promise<void>;
}

export class MemoryRotationStore implements RotationStore {
  private state: RotationState = {};
  async load(): Promise<RotationState> {
    return { ...this.state };
  }
  async save(state: RotationState): Promise<void> {
    this.state = { ...state };
  }
}

/** The part of Workers KV the service needs. */
export interface KvLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

/**
 * Persists rotation in Workers KV. KV is eventually consistent, so two leads that arrive in the
 * same second at different locations can land on the same agent. Fine for a demo, and noted in
 * the README. A Durable Object would remove the race.
 */
export class KvRotationStore implements RotationStore {
  constructor(
    private readonly kv: KvLike,
    private readonly key = "rotation:v1",
  ) {}
  async load(): Promise<RotationState> {
    const raw = await this.kv.get(this.key);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as RotationState) : {};
    } catch {
      return {};
    }
  }
  async save(state: RotationState): Promise<void> {
    await this.kv.put(this.key, JSON.stringify(state));
  }
}

/** The agent who has waited longest, meaning the lowest sequence number. Never assigned goes first. */
export function chooseAgent(candidates: Agent[], state: RotationState): Agent | undefined {
  let best: Agent | undefined;
  for (const a of candidates) {
    if (!best) {
      best = a;
      continue;
    }
    const sa = state[a.id] ?? 0;
    const sb = state[best.id] ?? 0;
    if (sa < sb || (sa === sb && a.id < best.id)) best = a;
  }
  return best;
}

export class RoundRobin {
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private readonly store: RotationStore) {}

  /** Picks the next agent and records it. Calls in one isolate are serialized, so bulk loads stay fair. */
  next(candidates: Agent[]): Promise<Agent | undefined> {
    const run = async (): Promise<Agent | undefined> => {
      const state = await this.store.load();
      const agent = chooseAgent(candidates, state);
      if (!agent) return undefined;
      const max = Math.max(0, ...Object.values(state));
      state[agent.id] = max + 1;
      await this.store.save(state);
      return agent;
    };
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => undefined);
    return result;
  }
}
