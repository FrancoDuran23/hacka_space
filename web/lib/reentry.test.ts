import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { perigeeApogeeKm, satrecFor, tleFields } from "./orbit";
import { REENTRY_THRESHOLD_KM, postBurnLine2, verifyReentry } from "./reentry";
import { SL16_TLE, tleChecksum } from "../test/fixtures";

describe("postBurnLine2", () => {
  const apogee = perigeeApogeeKm(satrecFor(SL16_TLE)).apogee;

  it("keeps a 69-column line 2 and the TLE checksum", () => {
    const line = postBurnLine2(SL16_TLE[1], apogee, 65);
    expect(line).toHaveLength(69);
    expect(line.startsWith("2 ")).toBe(true);
    expect(Number(line[68])).toBe(tleChecksum(line));
  });

  it("preserves inclination, node, argument and the revolution count", () => {
    fc.assert(
      fc.property(fc.double({ min: 50, max: apogee - 10, noNaN: true }), (perigee) => {
        const line = postBurnLine2(SL16_TLE[1], apogee, perigee);
        expect(line.slice(0, 26)).toBe(SL16_TLE[1].slice(0, 26));
        expect(line.slice(33, 52)).toBe(SL16_TLE[1].slice(33, 52));
        expect(line.slice(63, 68)).toBe(SL16_TLE[1].slice(63, 68));
        expect(Number(line[68])).toBe(tleChecksum(line));
      }),
    );
  });

  it("writes the eccentricity of the requested perigee and raises mean motion when the orbit shrinks", () => {
    fc.assert(
      fc.property(fc.double({ min: 80, max: apogee - 20, noNaN: true }), (perigee) => {
        const ra = apogee + 6371;
        const rp = perigee + 6371;
        const ecc = Math.round(((ra - rp) / (ra + rp)) * 1e7)
          .toString()
          .padStart(7, "0")
          .slice(0, 7);
        const line = postBurnLine2(SL16_TLE[1], apogee, perigee);
        expect(line.slice(26, 33)).toBe(ecc);
        const before = tleFields(SL16_TLE)!.meanMotionRevDay;
        const after = Number(line.slice(52, 63));
        expect(after).toBeGreaterThan(before);
      }),
    );
  });

  it("does not rewrite the caller's line", () => {
    const original = SL16_TLE[1];
    postBurnLine2(original, apogee, 65);
    expect(SL16_TLE[1]).toBe(original);
  });
});

describe("verifyReentry", () => {
  it("accepts a burn that drops perigee under the 120 km threshold", () => {
    const at = new Date("2026-11-11T12:00:00.000Z");
    const result = verifyReentry(SL16_TLE, at);
    expect(result.reentered).toBe(true);
    expect(result.perigeeAfterKm).toBeGreaterThan(50);
    expect(result.perigeeAfterKm).toBeLessThan(REENTRY_THRESHOLD_KM);
    expect(result.minAltitudeKm).toBeLessThan(REENTRY_THRESHOLD_KM);
    expect(result.perigeeBeforeKm).toBeGreaterThan(result.perigeeAfterKm);
    expect(result.trackedTle[0]).toBe(SL16_TLE[0]);
    expect(result.trackedTle[1]).toHaveLength(69);
    expect(Number(result.trackedTle[1][68])).toBe(tleChecksum(result.trackedTle[1]));
    expect(result.evidenceHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(verifyReentry(SL16_TLE, at).evidenceHash).toBe(result.evidenceHash);
    expect(verifyReentry(SL16_TLE, new Date(at.getTime() + 60_000)).evidenceHash).not.toBe(
      result.evidenceHash,
    );
  });
});
