import { describe, expect, test } from "bun:test";
import type { Feature } from "geojson";
import { buildAtcTags, parseTagImageId, tagCell, tagImageId } from "./atcTags";
import { useAirportCodes } from "./airportCodes";
import type { DatafeedController } from "./datafeed";

function station(
  callsign: string,
  facility: number,
  extra: Partial<DatafeedController> = {},
): DatafeedController {
  return {
    callsign,
    cid: "1",
    facility,
    frequency: "118.100",
    latitude: "31.2",
    longitude: "121.4",
    logon_time: "2026-09-26 00:00:00",
    name: "",
    rating: 5,
    text_atis: [],
    ...extra,
  };
}

/** Extending 出去的那种要素（`atcCoverage.ts` 的 `addExtended`）。 */
function extended(
  callsign: string,
  origin: string,
  facility: number,
  at: [number, number],
): Feature {
  return {
    type: "Feature",
    properties: { callsign, station: origin, frequency: "", facility },
    geometry: { type: "Point", coordinates: [at[1], at[0]] },
  };
}

const coords: Record<string, [number, number]> = {
  ZSSS: [31.198, 121.336],
  ZSPD: [31.143, 121.805],
  KMEM: [35.042, -89.977],
};
const airportAt = (icao: string) => coords[icao] ?? null;

const summary = (stations: DatafeedController[], ext: Feature[] = []) =>
  buildAtcTags(stations, ext, airportAt).features.map((f) => [
    f.properties?.icao,
    f.properties?.mask,
    f.properties?.station,
  ]);

describe("buildAtcTags", () => {
  test("一个场一个标牌，四格按 D G T A", () => {
    expect(
      summary([
        station("ZSPD_TWR", 4),
        station("ZSPD_DEL", 2),
        station("ZSSS_GND", 3),
      ]),
    ).toEqual([
      ["ZSPD", "1010", "ZSPD_TWR"],
      ["ZSSS", "0100", "ZSSS_GND"],
    ]);
  });

  test("ATIS 点亮 A，后缀认得出来就按后缀认", () => {
    expect(summary([station("ZSPD_ATIS", 7), station("ZSPD_GND", 3)])).toEqual([
      ["ZSPD", "0101", "ZSPD_GND"],
    ]);
    expect(tagCell(station("ZSPD_TWR", 5))).toBe(2);
    expect(tagCell(station("ZSPD_ATIS", 4))).toBe(3);
  });

  test("点开的是排得最高的那个席位：TWR > GND > DEL > ATIS", () => {
    expect(
      summary([
        station("ZSSS_ATIS", 7),
        station("ZSSS_DEL", 2),
        station("ZSSS_GND", 3),
      ]),
    ).toEqual([["ZSSS", "1101", "ZSSS_GND"]]);
    expect(summary([station("ZSSS_ATIS", 7), station("ZSSS_DEL", 2)])).toEqual([
      ["ZSSS", "1001", "ZSSS_DEL"],
    ]);
    expect(summary([station("ZSSS_ATIS", 7)])).toEqual([
      ["ZSSS", "0001", "ZSSS_ATIS"],
    ]);
  });

  test("落在机场坐标上，查不到时退回第一个席位自己的坐标", () => {
    const [known] = buildAtcTags(
      [station("ZSSS_TWR", 4)],
      [],
      airportAt,
    ).features;
    expect(known.geometry).toEqual({
      type: "Point",
      coordinates: [121.336, 31.198],
    });
    const [unknown] = buildAtcTags(
      [
        station("ZXXX_GND", 3, { latitude: "30", longitude: "110" }),
        station("ZXXX_TWR", 4, { latitude: "31", longitude: "111" }),
      ],
      [],
      airportAt,
    ).features;
    expect(unknown.geometry).toEqual({
      type: "Point",
      coordinates: [110, 30],
    });
  });

  test("两处都没有坐标就不出标牌", () => {
    expect(
      summary([station("ZXXX_TWR", 4, { latitude: "0", longitude: "0" })]),
    ).toEqual([]);
  });

  test("Extending 出去的场一样点亮，点开回到原席位", () => {
    expect(
      summary(
        [station("ZSPD_TWR", 4)],
        [extended("ZSSS_TWR", "ZSPD_TWR", 4, coords.ZSSS)],
      ),
    ).toEqual([
      ["ZSPD", "0010", "ZSPD_TWR"],
      ["ZSSS", "0010", "ZSPD_TWR"],
    ]);
  });

  test("Extending 和本场席位并进同一个标牌", () => {
    expect(
      summary(
        [station("ZSSS_GND", 3)],
        [extended("ZSSS_TWR", "ZSPD_TWR", 4, coords.ZSSS)],
      ),
    ).toEqual([["ZSSS", "0110", "ZSPD_TWR"]]);
  });

  test("三字码落到 ICAO", () => {
    useAirportCodes({ version: "test", real: { MEM: "KMEM" }, pseudo: {} });
    try {
      expect(summary([station("MEM_TWR", 4)])).toEqual([
        ["KMEM", "0010", "MEM_TWR"],
      ]);
    } finally {
      useAirportCodes(null);
    }
  });

  test("只有区域 / 进近的场不出标牌", () => {
    expect(
      summary([
        station("ZSHA_CTR", 6),
        station("ZSSS_APP", 5),
        station("PRC_FSS", 1),
      ]),
    ).toEqual([]);
  });
});

describe("标牌图片名", () => {
  test("往返", () => {
    const id = tagImageId("ZSSS", "1011", "dark");
    expect(parseTagImageId(id)).toEqual({
      icao: "ZSSS",
      mask: "1011",
      theme: "dark",
    });
  });

  test("别的图片名不认", () => {
    expect(parseTagImageId("vor-light")).toBeNull();
    expect(parseTagImageId("atc-box")).toBeNull();
    expect(parseTagImageId("atc-tag:ZSSS:10x1:light")).toBeNull();
    expect(parseTagImageId("atc-tag:ZSSS:1011:sepia")).toBeNull();
  });
});
