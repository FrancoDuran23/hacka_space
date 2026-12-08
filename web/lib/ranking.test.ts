import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { rankOperators } from "./ranking";
import { DAY } from "./status";
import { debris } from "../test/fixtures";

const NOW = Date.parse("2026-06-01T00:00:00.000Z");

describe("rankOperators", () => {
  it("counts a past deadline as forfeited even while the stored status is still active", () => {
    const ranks = rankOperators(
      [
        debris({
          owner: "Roscosmos",
          deposit: 300,
          deadline: new Date(NOW - DAY).toISOString(),
          onChain: true,
        }),
        debris({ owner: "ESA", objectId: 2, deposit: 100, status: "REFUNDED", onChain: true }),
        debris({
          owner: "ESA",
          objectId: 3,
          deposit: 50,
          deadline: new Date(NOW + 2 * DAY).toISOString(),
        }),
        debris({ owner: "Roscosmos", objectId: 4, deposit: 20, status: "REFUNDED" }),
      ],
      NOW,
    );

    expect(ranks.map((r) => r.operator)).toEqual(["Roscosmos", "ESA"]);
    expect(ranks[0]).toMatchObject({
      forfeited: 300,
      forfeitedCount: 1,
      refunded: 20,
      refundedCount: 1,
      locked: 0,
      openCount: 0,
      compliance: 0.5,
      onChain: 1,
      total: 2,
    });
    expect(ranks[1]).toMatchObject({
      forfeited: 0,
      refunded: 100,
      locked: 50,
      openCount: 1,
      compliance: 1,
      onChain: 1,
      total: 2,
    });
  });

  it("breaks ties by forfeited count, then by operator name", () => {
    const ranks = rankOperators(
      [
        debris({ owner: "NASA", deposit: 10, status: "FORFEITED" }),
        debris({ owner: "CMA", objectId: 2, deposit: 10, status: "FORFEITED" }),
        debris({ owner: "CMA", objectId: 3, deposit: 0, status: "FORFEITED" }),
      ],
      NOW,
    );
    expect(ranks.map((r) => r.operator)).toEqual(["CMA", "NASA"]);
  });

  it("leaves compliance empty until an escrow settles", () => {
    const [only] = rankOperators(
      [debris({ deadline: new Date(NOW + 10 * DAY).toISOString() })],
      NOW,
    );
    expect(only.compliance).toBeNull();
    expect(only.locked).toBe(100_000);
    expect(only.openCount).toBe(1);
  });

  it("conserves deposits, counts and sort order for any set of escrows", () => {
    const owner = fc.constantFrom("ESA", "NASA", "CMA", "CONAE");
    const row = fc.record({
      owner,
      deposit: fc.integer({ min: 0, max: 5_000 }),
      onChain: fc.boolean(),
      settled: fc.constantFrom(
        "open" as const,
        "refunded" as const,
        "forfeited" as const,
        "overdue" as const,
      ),
    });

    fc.assert(
      fc.property(fc.array(row, { maxLength: 30 }), (rows) => {
        const objects = rows.map((r, i) =>
          debris({
            objectId: i + 1,
            owner: r.owner,
            deposit: r.deposit,
            onChain: r.onChain,
            status: r.settled === "refunded" ? "REFUNDED" : "ACTIVE",
            deadline: new Date(NOW + (r.settled === "overdue" ? -DAY : 10 * DAY)).toISOString(),
            ...(r.settled === "forfeited" ? { status: "FORFEITED" as const } : {}),
          }),
        );
        const ranks = rankOperators(objects, NOW);

        expect(ranks.reduce((s, r) => s + r.total, 0)).toBe(objects.length);
        expect(ranks.reduce((s, r) => s + r.forfeited + r.refunded + r.locked, 0)).toBe(
          objects.reduce((s, o) => s + o.deposit, 0),
        );
        expect(ranks.reduce((s, r) => s + r.onChain, 0)).toBe(
          objects.filter((o) => o.onChain).length,
        );

        for (const r of ranks) {
          const settled = r.forfeitedCount + r.refundedCount;
          if (settled === 0) expect(r.compliance).toBeNull();
          else expect(r.compliance).toBeCloseTo(r.refundedCount / settled, 12);
          expect(r.forfeitedCount + r.refundedCount + r.openCount).toBe(r.total);
        }

        for (let i = 1; i < ranks.length; i++) {
          const a = ranks[i - 1];
          const b = ranks[i];
          const order =
            b.forfeited < a.forfeited ||
            (b.forfeited === a.forfeited && b.forfeitedCount < a.forfeitedCount) ||
            (b.forfeited === a.forfeited &&
              b.forfeitedCount === a.forfeitedCount &&
              a.operator.localeCompare(b.operator) <= 0);
          expect(order).toBe(true);
        }
      }),
    );
  });
});
