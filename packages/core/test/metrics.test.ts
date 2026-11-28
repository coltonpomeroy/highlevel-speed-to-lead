import { describe, expect, it } from "vitest";
import { computeMetrics, median, type ResponseRecord } from "../src/index.ts";

const at = (m: number) => new Date(Date.UTC(2026, 10, 28, 16, m)).toISOString();
const rec = (id: string, agent: string, source: string, answeredAfter: number | null): ResponseRecord => ({
  contactId: id,
  agentId: agent,
  source,
  inboundAt: at(0),
  firstResponseAt: answeredAfter === null ? null : at(answeredAfter),
});

describe("metrics", () => {
  it("computes median, average and percent fast", () => {
    const m = computeMetrics(
      [
        rec("1", "a", "portal", 2),
        rec("2", "a", "portal", 4),
        rec("3", "b", "call", 10),
        rec("4", "b", "call", 20),
        rec("5", "b", "call", null),
      ],
      5,
      new Date(at(30)),
    );
    expect(m).toMatchObject({
      total: 5,
      answered: 4,
      waiting: 1,
      medianMinutes: 7,
      averageMinutes: 9,
      percentFast: 50,
    });
    expect(m.byAgent.find((b) => b.key === "a")).toMatchObject({ medianMinutes: 3, percentFast: 100 });
    expect(m.byAgent.find((b) => b.key === "b")).toMatchObject({ answered: 2, waiting: 1, percentFast: 0 });
    expect(m.bySource.map((b) => b.key)).toEqual(["call", "portal"]);
    expect(m.waitingNow).toEqual([{ contactId: "5", agentId: "b", source: "call", minutesWaiting: 30 }]);
  });

  it("handles an empty set", () => {
    const m = computeMetrics([], 5, new Date());
    expect(m).toMatchObject({
      total: 0,
      medianMinutes: null,
      averageMinutes: null,
      percentFast: null,
      byAgent: [],
      waitingNow: [],
    });
  });

  it("median handles odd, even and empty", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});
