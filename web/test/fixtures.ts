import type { DebrisObject } from "@/lib/types";

/** SL-16 rocket body, CelesTrak GP baked in web/data/escrows.json. */
export const SL16_TLE: [string, string] = [
  "1 22220U 92076B   26315.30012318 -.00000176  00000+0 -63631-4 0  9995",
  "2 22220  71.0020  28.8797 0010438  75.9405 352.1314 14.16888711756762",
];

/** TLE checksum (mod 10 of digits, with '-' counting as 1) over the first 68 columns. */
export function tleChecksum(line: string): number {
  let sum = 0;
  for (const ch of line.slice(0, 68)) {
    if (ch >= "0" && ch <= "9") sum += Number(ch);
    else if (ch === "-") sum += 1;
  }
  return sum % 10;
}

export function debris(partial: Partial<DebrisObject> = {}): DebrisObject {
  return {
    objectId: 1,
    name: "OBJ",
    kind: "satellite",
    owner: "ESA",
    country: "ESA",
    massKg: 100,
    tle: [SL16_TLE[0], SL16_TLE[1]],
    band: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    deadline: "2026-06-01T00:00:00.000Z",
    status: "ACTIVE",
    deposit: 100_000,
    netBalance: 100_000,
    riskPerDay: 0,
    settledAt: null,
    onChain: false,
    history: [],
    ...partial,
  };
}
