import { describe, expect, it } from "vitest";
import { KvRotationStore, MemoryRotationStore, RoundRobin, chooseAgent, type KvLike } from "../src/index.ts";
import { TEST_AGENTS } from "../src/testing/index.ts";

const team = TEST_AGENTS.filter((a) => a.team === "Portal Buyers");

describe("round robin", () => {
  it("picks the agent who has waited longest", () => {
    expect(chooseAgent(team, { a1: 5, a2: 3 })?.id).toBe("a2");
    expect(chooseAgent(team, { a1: 5 })?.id).toBe("a2");
    expect(chooseAgent(team, {})?.id).toBe("a1");
  });

  it("returns nothing for an empty team", () => {
    expect(chooseAgent([], {})).toBeUndefined();
  });

  it("alternates between two agents", async () => {
    const rr = new RoundRobin(new MemoryRotationStore());
    const order: string[] = [];
    for (let i = 0; i < 5; i++) order.push((await rr.next(team))!.id);
    expect(order).toEqual(["a1", "a2", "a1", "a2", "a1"]);
  });

  it("stays fair across a 200 lead bulk load run in parallel", async () => {
    const four = [...team, { ...team[0]!, id: "a3" }, { ...team[0]!, id: "a4" }];
    const rr = new RoundRobin(new MemoryRotationStore());
    const picks = await Promise.all(Array.from({ length: 200 }, () => rr.next(four)));
    const counts = new Map<string, number>();
    for (const p of picks) counts.set(p!.id, (counts.get(p!.id) ?? 0) + 1);
    expect([...counts.values()]).toEqual([50, 50, 50, 50]);
  });

  it("is fair when 200 leads go to three agents", async () => {
    const three = [...team, { ...team[0]!, id: "a3" }];
    const rr = new RoundRobin(new MemoryRotationStore());
    const counts = new Map<string, number>();
    for (let i = 0; i < 200; i++) {
      const a = (await rr.next(three))!;
      counts.set(a.id, (counts.get(a.id) ?? 0) + 1);
    }
    const values = [...counts.values()];
    expect(Math.max(...values) - Math.min(...values)).toBeLessThanOrEqual(1);
  });

  it("gives a newly added agent the next lead", async () => {
    const rr = new RoundRobin(new MemoryRotationStore());
    for (let i = 0; i < 4; i++) await rr.next(team);
    const withNew = [...team, { ...team[0]!, id: "a3" }];
    expect((await rr.next(withNew))!.id).toBe("a3");
  });

  it("persists through a KV style store", async () => {
    const data = new Map<string, string>();
    const kv: KvLike = {
      get: async (k) => data.get(k) ?? null,
      put: async (k, v) => void data.set(k, v),
    };
    const first = new RoundRobin(new KvRotationStore(kv));
    expect((await first.next(team))!.id).toBe("a1");
    const second = new RoundRobin(new KvRotationStore(kv));
    expect((await second.next(team))!.id).toBe("a2");
  });

  it("recovers from corrupt KV state", async () => {
    const kv: KvLike = { get: async () => "{not json", put: async () => undefined };
    expect(await new KvRotationStore(kv).load()).toEqual({});
  });
});
