import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { alpha5, ommToTle, type Omm } from "./omm";
import {
  EARTH_RADIUS_KM,
  eciScene,
  gmstAt,
  latLonToLocal,
  perigeeApogeeKm,
  periodMinutes,
  satrecFor,
  sunDirection,
  telemetry,
  tleEpochISO,
  tleFields,
  type Vec3Like,
} from "./orbit";
import { SL16_TLE, tleChecksum } from "../test/fixtures";

const MU = 398600.4418;

function vec(): Vec3Like & { x: number; y: number; z: number } {
  return {
    x: 0,
    y: 0,
    z: 0,
    set(x: number, y: number, z: number) {
      this.x = x;
      this.y = y;
      this.z = z;
    },
  };
}

describe("TLE column decode", () => {
  it("reads the SL-16 element set and a signed bstar", () => {
    const fields = tleFields(SL16_TLE);
    expect(fields).not.toBeNull();
    expect(fields!.inclinationDeg).toBeCloseTo(71.002, 3);
    expect(fields!.raanDeg).toBeCloseTo(28.8797, 4);
    expect(fields!.eccentricity).toBeCloseTo(0.0010438, 7);
    expect(fields!.meanMotionRevDay).toBeCloseTo(14.16888711, 8);
    expect(fields!.revAtEpoch).toBe(75676);
    expect(fields!.bstar).toBeCloseTo(-6.3631e-5, 12);
    expect(fields!.epochISO).toMatch(/^2026-11-11T/);
  });

  it("rejects lines that are not a TLE pair", () => {
    expect(tleFields(["not a tle", SL16_TLE[1]])).toBeNull();
    expect(tleFields([SL16_TLE[0], "3 22220"])).toBeNull();
    expect(tleFields(["", ""])).toBeNull();
  });

  it("pivots the two-digit epoch year at 57, the TLE convention", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 99 }), fc.integer({ min: 1, max: 365 }), (yy, day) => {
        const body = `${String(yy).padStart(2, "0")}${day.toFixed(8).padStart(12, "0")}`;
        const line = `${" ".repeat(17)}${body}`;
        const iso = tleEpochISO(line);
        const year = yy < 57 ? 2000 + yy : 1900 + yy;
        const expected = new Date(Date.UTC(year, 0, 1) + (day - 1) * 86_400_000).toISOString();
        expect(iso).toBe(expected);
      }),
    );
  });

  it("returns null when the epoch columns are not numbers", () => {
    expect(tleEpochISO("1 25544U")).toBeNull();
    expect(tleEpochISO(`${" ".repeat(17)}abcdefghijklmn`)).toBeNull();
  });
});

describe("SGP4 scene mapping", () => {
  const rec = satrecFor(SL16_TLE);
  const epoch = new Date(tleEpochISO(SL16_TLE[0])!);

  it("caches a satrec by its first line", () => {
    expect(satrecFor(SL16_TLE)).toBe(rec);
    const other: [string, string] = [SL16_TLE[0].replace("22220", "22221"), SL16_TLE[1]];
    expect(satrecFor(other)).not.toBe(rec);
  });

  it("places the object outside the Earth and reports a LEO speed", () => {
    const out = vec();
    expect(eciScene(rec, epoch, out)).toBe(true);
    const radius = Math.hypot(out.x, out.y, out.z);
    expect(radius).toBeGreaterThan(1);
    expect(radius).toBeLessThan(1.5);

    const tel = telemetry(rec, epoch);
    expect(tel).not.toBeNull();
    expect(tel!.altitudeKm).toBeGreaterThan(150);
    expect(tel!.altitudeKm).toBeLessThan(2000);
    expect(tel!.speedKms).toBeGreaterThan(6);
    expect(tel!.speedKms).toBeLessThan(9);
  });

  it("matches the Keplerian period and perigee derived from mean motion", () => {
    const fields = tleFields(SL16_TLE)!;
    const n = (fields.meanMotionRevDay * 2 * Math.PI) / 86400;
    const a = Math.cbrt(MU / (n * n));
    const perigee = a * (1 - fields.eccentricity) - EARTH_RADIUS_KM;
    const apogee = a * (1 + fields.eccentricity) - EARTH_RADIUS_KM;
    // SGP4 stores the Brouwer mean motion, a fraction off the Kozai value printed in the TLE.
    expect(periodMinutes(rec)).toBeCloseTo(1440 / fields.meanMotionRevDay, 1);
    expect(perigeeApogeeKm(rec).perigee).toBeCloseTo(perigee, -1);
    expect(perigeeApogeeKm(rec).apogee).toBeCloseTo(apogee, -1);
    expect(perigee).toBeLessThan(apogee);
  });

  it("keeps the sun direction a unit vector", () => {
    fc.assert(
      fc.property(
        fc.date({
          min: new Date("2000-01-01T00:00:00Z"),
          max: new Date("2036-01-01T00:00:00Z"),
          noInvalidDate: true,
        }),
        (date) => {
          const [x, y, z] = sunDirection(date);
          expect(Math.hypot(x, y, z)).toBeCloseTo(1, 8);
          expect(Number.isFinite(gmstAt(date))).toBe(true);
        },
      ),
    );
  });

  it("advances GMST as time passes", () => {
    const t = new Date("2026-06-01T00:00:00Z");
    expect(gmstAt(new Date(t.getTime() + 3_600_000))).not.toBeCloseTo(gmstAt(t), 2);
  });
});

describe("latLonToLocal", () => {
  it("puts the equator at lon 0 on +X and the north pole on +Y", () => {
    const equator = latLonToLocal(0, 0);
    expect(equator[0]).toBeCloseTo(1, 10);
    expect(equator[1]).toBeCloseTo(0, 10);
    expect(equator[2]).toBeCloseTo(0, 10);
    const north = latLonToLocal(90, 40);
    expect(north[0]).toBeCloseTo(0, 10);
    expect(north[1]).toBeCloseTo(1, 10);
    expect(north[2]).toBeCloseTo(0, 10);
    const east = latLonToLocal(0, 90);
    expect(east[0]).toBeCloseTo(0, 10);
    expect(east[1]).toBeCloseTo(0, 10);
    expect(east[2]).toBeCloseTo(-1, 10);
  });

  it("lands on the sphere of the requested radius", () => {
    fc.assert(
      fc.property(
        fc.double({ min: -90, max: 90, noNaN: true }),
        fc.double({ min: -180, max: 180, noNaN: true }),
        fc.double({ min: 0.25, max: 4, noNaN: true }),
        (lat, lon, r) => {
          const [x, y, z] = latLonToLocal(lat, lon, r);
          expect(Math.hypot(x, y, z)).toBeCloseTo(r, 8);
        },
      ),
    );
  });
});

describe("OMM to TLE", () => {
  const sample: Omm = {
    OBJECT_ID: "1992-076B",
    EPOCH: "2026-11-11T07:12:10.642752Z",
    MEAN_MOTION: 14.16888711,
    ECCENTRICITY: 0.0010438,
    INCLINATION: 71.002,
    RA_OF_ASC_NODE: 28.8797,
    ARG_OF_PERICENTER: 75.9405,
    MEAN_ANOMALY: 352.1314,
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: "U",
    NORAD_CAT_ID: 22220,
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: 75676,
    BSTAR: -6.3631e-5,
    MEAN_MOTION_DOT: -0.00000176,
    MEAN_MOTION_DDOT: 0,
  };

  it("emits 69-column lines whose checksum digit matches the TLE spec", () => {
    const [l1, l2] = ommToTle(sample);
    expect(l1).toHaveLength(69);
    expect(l2).toHaveLength(69);
    expect(Number(l1[68])).toBe(tleChecksum(l1));
    expect(Number(l2[68])).toBe(tleChecksum(l2));
    const fields = tleFields([l1, l2]);
    expect(fields!.inclinationDeg).toBeCloseTo(sample.INCLINATION, 3);
    expect(fields!.eccentricity).toBeCloseTo(sample.ECCENTRICITY, 6);
    expect(fields!.meanMotionRevDay).toBeCloseTo(sample.MEAN_MOTION, 5);
  });

  it("encodes catalog numbers through Alpha-5 and rejects those past the scheme", () => {
    expect(alpha5(1)).toBe("00001");
    expect(alpha5(99999)).toBe("99999");
    expect(alpha5(100000)).toBe("A0000");
    expect(alpha5(339999)).toBe("Z9999");
    expect(() => alpha5(340000)).toThrow(/Alpha-5/);

    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 339999 }), (norad) => {
        const encoded = alpha5(norad);
        expect(encoded).toHaveLength(5);
        const decoded = /^\d{5}$/.test(encoded)
          ? Number(encoded)
          : (alphabet.indexOf(encoded[0]) + 10) * 10_000 + Number(encoded.slice(1));
        expect(decoded).toBe(norad);
      }),
    );
  });

  it("keeps a valid checksum for elements inside the fixed-width columns", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 339999 }),
        fc.double({ min: 0.5, max: 16, noNaN: true }),
        fc.double({ min: 0, max: 0.2, noNaN: true }),
        fc.double({ min: 0, max: 180, noNaN: true }),
        (norad, motion, ecc, inc) => {
          const [l1, l2] = ommToTle({
            ...sample,
            NORAD_CAT_ID: norad,
            MEAN_MOTION: motion,
            ECCENTRICITY: ecc,
            INCLINATION: inc,
            BSTAR: 0,
            MEAN_MOTION_DOT: 0,
            MEAN_MOTION_DDOT: 0,
          });
          expect(l1).toHaveLength(69);
          expect(l2).toHaveLength(69);
          expect(Number(l1[68])).toBe(tleChecksum(l1));
          expect(Number(l2[68])).toBe(tleChecksum(l2));
        },
      ),
    );
  });
});
