import { expect, test, describe } from "bun:test";
import {
  controllerCoord,
  toOwnPoint,
  toTrafficPoints,
  type Datafeed,
  type DatafeedPilot,
} from "@/lib/datafeed";
import { distanceNm } from "@/lib/geo";
import { altitudeBand, flightLevel, isOnGround } from "@/lib/traffic";

const pilot = (over: Partial<DatafeedPilot>): DatafeedPilot => ({
  callsign: "CES123",
  cid: "1",
  logon_time: "",
  name: "",
  altitude: 30000,
  groundspeed: 450,
  heading: 90,
  latitude: 31,
  longitude: 121,
  ...over,
});

const feed = (pilots: DatafeedPilot[]): Datafeed => ({
  atis: [],
  controllers: [],
  general: { atc: 0, pilots: pilots.length, update: "", update_timestamp: 0 },
  pilots,
});

describe("controllerCoord", () => {
  const at = (latitude: string, longitude: string) =>
    controllerCoord({ latitude, longitude });

  test("赤道和本初子午线上的坐标是真的", () => {
    expect(at("0", "103.5")).toEqual([103.5, 0]);
    expect(at("51.5", "0")).toEqual([0, 51.5]);
  });

  test("(0,0) 是没报坐标，丢掉", () => {
    expect(at("0", "0")).toBeNull();
    expect(at("0.0", "-0")).toBeNull();
  });

  test("空串和脏值丢掉，不当成 0", () => {
    expect(at("", "121")).toBeNull();
    expect(at(" ", "121")).toBeNull();
    expect(at("31", "abc")).toBeNull();
  });
});

describe("toTrafficPoints 的 near", () => {
  const f = feed([pilot({ cid: "2", latitude: 32, longitude: 122 })]);

  test("没有自己的位置时是 0", () => {
    const out = toTrafficPoints(f, null, altitudeBand, isOnGround, flightLevel);
    expect(out.features[0].properties?.near).toBe(0);
  });

  test("有自己的位置时是到自己的海里数", () => {
    const out = toTrafficPoints(
      f,
      null,
      altitudeBand,
      isOnGround,
      flightLevel,
      { lat: 31, lon: 121 },
    );
    const near = out.features[0].properties?.near as number;
    expect(near).toBeCloseTo(distanceNm([31, 121], [32, 122]), 3);
    expect(near).toBeGreaterThan(70);
  });
});

describe("toOwnPoint 的 onGround", () => {
  test("在飞是 0，地面是 1", () => {
    expect(toOwnPoint(pilot({})).features[0].properties?.onGround).toBe(0);
    expect(
      toOwnPoint(pilot({ groundspeed: 10 })).features[0].properties?.onGround,
    ).toBe(1);
  });
});
