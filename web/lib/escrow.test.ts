import fc from "fast-check";
import { keccak256, toUtf8Bytes } from "ethers";
import { describe, expect, it } from "vitest";
import { registrationTerms, OBJECT_KIND } from "./registration";
import { DAY, balanceSeries, computeStats, netBalanceAt, statusAt } from "./status";
import type { SatcatRecord } from "./celestrak";
import { debris } from "../test/fixtures";

function record(partial: Partial<SatcatRecord> = {}): SatcatRecord {
  return {
    OBJECT_NAME: "ENVISAT",
    OBJECT_ID: "2002-009A",
    NORAD_CAT_ID: 27386,
    OBJECT_TYPE: "PAY",
    OPS_STATUS_CODE: "D",
    OWNER: "ESA",
    LAUNCH_DATE: "2002-03-01",
    DECAY_DATE: "",
    APOGEE: 767,
    PERIGEE: 766,
    ...partial,
  };
}

describe("registration terms", () => {
  it("assigns the band from apogee the same way the relayer does", () => {
    expect(registrationTerms(record({ APOGEE: 599.9 })).band).toBe(0);
    expect(registrationTerms(record({ APOGEE: 600 })).band).toBe(1);
    expect(registrationTerms(record({ APOGEE: 900 })).band).toBe(1);
    expect(registrationTerms(record({ APOGEE: 900.1 })).band).toBe(2);

    fc.assert(
      fc.property(fc.double({ min: 0, max: 40_000, noNaN: true }), (apogee) => {
        const band = registrationTerms(record({ APOGEE: apogee })).band;
        if (apogee < 600) expect(band).toBe(0);
        else if (apogee <= 900) expect(band).toBe(1);
        else expect(band).toBe(2);
      }),
    );
  });

  it("anchors a pre-1970 launch to the epoch and keeps later dates", () => {
    expect(registrationTerms(record({ LAUNCH_DATE: "2002-03-01T00:00:00.000Z" })).launchedAt).toBe(
      1014940800n,
    );
    expect(registrationTerms(record({ LAUNCH_DATE: "1969-09-30T00:00:00.000Z" })).launchedAt).toBe(
      1n,
    );
    expect(registrationTerms(record({ LAUNCH_DATE: "1970-01-01T00:00:00.000Z" })).launchedAt).toBe(
      1n,
    );

    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2_000_000_000_000 }), (ms) => {
        const launchedAt = registrationTerms(
          record({ LAUNCH_DATE: new Date(ms).toISOString() }),
        ).launchedAt;
        expect(launchedAt).toBe(BigInt(Math.max(Math.floor(ms / 1000), 1)));
      }),
    );
  });

  it("hashes the raw record and changes the hash when the record changes", () => {
    const row = record();
    const terms = registrationTerms(row);
    expect(terms.dataHash).toBe(keccak256(toUtf8Bytes(JSON.stringify(row))));
    expect(registrationTerms(record({ APOGEE: 100 })).dataHash).not.toBe(terms.dataHash);
    expect(registrationTerms(row).dataHash).toBe(terms.dataHash);
  });

  it("maps SATCAT object types onto the console's kinds", () => {
    expect(OBJECT_KIND).toEqual({
      PAY: "satellite",
      "R/B": "rocket-body",
      DEB: "fragment",
      UNK: "fragment",
    });
  });
});

describe("escrow status and balance", () => {
  const created = Date.parse("2026-01-01T00:00:00.000Z");

  it("derives expiring and forfeited from the deadline, and keeps a settlement sticky", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "ACTIVE" as const,
          "EXPIRING" as const,
          "FORFEITED" as const,
          "REFUNDED" as const,
        ),
        fc.integer({ min: -5 * DAY, max: 40 * DAY }),
        (status, left) => {
          const now = created + 10 * DAY;
          const o = debris({
            status,
            deadline: new Date(now + left).toISOString(),
            createdAt: new Date(created).toISOString(),
          });
          const got = statusAt(o, now);
          if (status === "REFUNDED") expect(got).toBe("REFUNDED");
          else if (status === "FORFEITED") expect(got).toBe("FORFEITED");
          else if (left <= 0) expect(got).toBe("FORFEITED");
          else if (left < DAY) expect(got).toBe("EXPIRING");
          else expect(got).toBe("ACTIVE");
        },
      ),
    );
  });

  it("treats the exact day boundary as still active and the deadline instant as forfeited", () => {
    const now = created + 10 * DAY;
    const active = debris({ deadline: new Date(now + DAY).toISOString() });
    const expiring = debris({ deadline: new Date(now + DAY - 1).toISOString() });
    const due = debris({ deadline: new Date(now).toISOString() });
    expect(statusAt(active, now)).toBe("ACTIVE");
    expect(statusAt(expiring, now)).toBe("EXPIRING");
    expect(statusAt(due, now)).toBe("FORFEITED");
  });

  it("holds the deposit while risk is zero and accrues risk only after registration", () => {
    const o = debris({ deposit: 1000, riskPerDay: 10, createdAt: new Date(created).toISOString() });
    expect(netBalanceAt(o, created - DAY)).toBe(0);
    expect(netBalanceAt(o, created)).toBe(1000);
    expect(netBalanceAt(o, created + 3 * DAY)).toBe(970);
  });

  it("stops the risk at a verified reentry and keeps accruing it after a forfeit", () => {
    const settledAt = new Date(created + 2 * DAY).toISOString();
    const refunded = debris({
      status: "REFUNDED",
      settledAt,
      deposit: 1000,
      riskPerDay: 10,
      createdAt: new Date(created).toISOString(),
    });
    expect(netBalanceAt(refunded, created + 2 * DAY)).toBe(980);
    expect(netBalanceAt(refunded, created + 10 * DAY)).toBe(980);

    const forfeited = debris({
      status: "FORFEITED",
      deposit: 1000,
      riskPerDay: 10,
      createdAt: new Date(created).toISOString(),
    });
    expect(netBalanceAt(forfeited, created + 4 * DAY)).toBe(960);
  });

  it("builds a balance series from registration to now", () => {
    const now = created + 4 * DAY;
    const o = debris({ deposit: 1000, riskPerDay: 10, createdAt: new Date(created).toISOString() });
    const series = balanceSeries(o, now, 4);
    expect(series).toHaveLength(5);
    expect(series[0]).toEqual({ t: created, v: 1000 });
    expect(series.at(-1)!.t).toBe(now);
    for (let i = 1; i < series.length; i++) expect(series[i].v).toBeLessThan(series[i - 1].v);
  });

  it("sums deposits by the status the clock implies", () => {
    const now = created + 10 * DAY;
    const objects = [
      debris({ owner: "ESA", deposit: 100, deadline: new Date(now + 2 * DAY).toISOString() }),
      debris({
        owner: "NASA",
        objectId: 2,
        deposit: 40,
        deadline: new Date(now + 3_600_000).toISOString(),
      }),
      debris({ owner: "ESA", objectId: 3, deposit: 7, status: "REFUNDED" }),
      debris({ owner: "NASA", objectId: 4, deposit: 9, deadline: new Date(now - 1).toISOString() }),
    ];
    const stats = computeStats(objects, now);
    expect(stats).toMatchObject({
      active: 1,
      expiring: 1,
      refunded: 1,
      forfeited: 1,
      totalLocked: 140,
      totalRefunded: 7,
      totalForfeited: 9,
    });
    expect(stats.operators).toEqual([
      { name: "ESA", amount: 107 },
      { name: "NASA", amount: 49 },
    ]);
  });
});
