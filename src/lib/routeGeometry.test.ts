import { describe, expect, test } from "bun:test";
import type { Feature, FeatureCollection } from "geojson";
import { legKey } from "@/lib/airways";
import {
  planPointsOnChart,
  pointFeatures,
  routeAirports,
  routeLines,
  type RoutePoint,
} from "@/lib/routeGeometry";

const route: RoutePoint[] = [
  { ident: "ZBAA", lat: 40.08, lon: 116.58, kind: "airport" },
  { ident: "ELKUR", lat: 39.8, lon: 117.2, kind: "sid", via: "ELKU4K" },
  { ident: "SASAN", lat: 38.0, lon: 118.0, kind: "fix", via: "A461" },
  { ident: "ZSSS", lat: 31.2, lon: 121.3, kind: "airport", via: "DCT" },
];

/**
 * 一条腿被丢掉只是图上少一截线，剩下的都画得好好的 —— 看不出来。所以腿数、每条腿
 * 的样式归属、交给航路网的那几条还在不在，都钉住。
 */
describe("routeLines", () => {
  test("n 个点 n-1 条腿，样式取自到达的那个点", () => {
    const lines = routeLines(route);
    expect(lines.features).toHaveLength(3);
    expect(lines.features.map((f) => f.properties?.procedure)).toEqual([
      1, 0, 0,
    ]);
    expect(lines.features.map((f) => f.properties?.via)).toEqual([
      "ELKU4K",
      "A461",
      "DCT",
    ]);
  });

  test("航路网点亮了的腿仍在集合里，只标上 onAirway", () => {
    const lines = routeLines(
      route,
      new Set([legKey("A461", "ELKUR", "SASAN")]),
    );
    expect(lines.features).toHaveLength(3);
    expect(lines.features.map((f) => f.properties?.onAirway)).toEqual([
      0, 1, 0,
    ]);
  });

  test("坐标是 [经, 纬]，首尾落在两个端点上", () => {
    const coords = (
      routeLines(route).features[2].geometry as { coordinates: number[][] }
    ).coordinates;
    expect(coords[0][0]).toBeCloseTo(118.0, 3);
    expect(coords[0][1]).toBeCloseTo(38.0, 3);
    expect(coords[coords.length - 1][0]).toBeCloseTo(121.3, 3);
    expect(coords[coords.length - 1][1]).toBeCloseTo(31.2, 3);
  });

  test("不到两个点就没有线", () => {
    expect(routeLines(route.slice(0, 1)).features).toEqual([]);
  });
});

/** 只有航路上的点该标名字；全国几百个机场都标上就是一团糊。 */
describe("pointFeatures", () => {
  test("onRoute 和 airport 两个标记", () => {
    const features = pointFeatures([
      { ...route[0], onRoute: true },
      { ident: "ZSPD", lat: 31.14, lon: 121.8, kind: "airport" },
      { ...route[2], onRoute: true },
    ]).features;
    expect(features.map((f) => f.properties)).toEqual([
      { ident: "ZBAA", key: "ZBAA|116.58|40.08", airport: 1, onRoute: 1 },
      { ident: "ZSPD", key: "ZSPD|121.8|31.14", airport: 1, onRoute: 0 },
      { ident: "SASAN", key: "SASAN|118|38", airport: 0, onRoute: 1 },
    ]);
  });

  /** 标注参与避让、会换方位：同一个点写两份名字不会叠在一起，而是挨着写两遍。 */
  test("计划里重复的点（起降同场、绕回来）只有第一次标名字", () => {
    const features = pointFeatures([
      { ident: "ZBAA", lat: 40.08, lon: 116.58, kind: "airport" },
      { ...route[0], onRoute: true },
      { ...route[2], onRoute: true },
      { ...route[1], onRoute: true },
      { ...route[2], onRoute: true },
      { ...route[0], onRoute: true },
      { ...route[0], lat: 40.1, onRoute: true },
    ]).features;
    expect(features.map((f) => f.properties?.onRoute)).toEqual([
      0, 1, 1, 1, 0, 0, 1,
    ]);
  });
});

/** 漏一个点，名字写两遍；多一个，图上少一个不在计划上的点名。 */
describe("planPointsOnChart", () => {
  const at = (
    ident: string,
    key: string,
    lon: number,
    lat: number,
  ): Feature => ({
    type: "Feature",
    properties: { ident, key },
    geometry: { type: "Point", coordinates: [lon, lat] },
  });
  const collection = (...features: Feature[]): FeatureCollection => ({
    type: "FeatureCollection",
    features,
  });

  test("代号和位置都对上才算；同名异地、同地异名、机场和几何点不算", () => {
    const match = planPointsOnChart(
      [
        ...route,
        { ident: "SHAPE", lat: 35, lon: 119, kind: "fix", shape: true },
      ],
      collection(
        at("SASAN", "SASAN", 118.005, 37.995),
        at("SASAN", "SASAN@RJ", 140, 38),
        at("OTHER", "OTHER", 118, 38),
        at("ZBAA", "ZBAA", 116.58, 40.08),
        at("SHAPE", "SHAPE", 119, 35),
      ),
      null,
    );
    expect(match).toEqual({ fixes: ["SASAN"], navaids: [], navaidPoints: [] });
  });

  test("导航台带回台的键和计划点的键", () => {
    const match = planPointsOnChart(
      route,
      null,
      collection(
        at("SASAN", "vor", 118.005, 38),
        at("SASAN", "far", 118.02, 38),
      ),
    );
    expect(match).toEqual({
      fixes: [],
      navaids: ["vor"],
      navaidPoints: [pointFeatures([route[2]]).features[0].properties?.key],
    });
  });

  test("没有计划时什么都对不上", () => {
    expect(
      planPointsOnChart([], collection(at("SASAN", "SASAN", 118, 38)), null),
    ).toEqual({ fixes: [], navaids: [], navaidPoints: [] });
  });
});

/** 漏一个机场，那个机场的名字地图上谁都不写；多一个，`airport-labels` 白白藏掉一个别的机场。 */
describe("routeAirports", () => {
  test("只要机场，去重排序，几何点不算", () => {
    expect(
      routeAirports([
        ...route,
        { ident: "ZSPD", lat: 31.14, lon: 121.8, kind: "airport", shape: true },
        { ...route[0] },
      ]),
    ).toEqual(["ZBAA", "ZSSS"]);
  });
});

describe("等待的方向箭头和航向", () => {
  const hold = {
    inboundTrue: 0,
    inboundMag: 347,
    turn: "R" as const,
    legNm: 4,
    radiusNm: 1,
  };

  test("每个等待两支箭头、一个入航航向，按那个点所在的段取色", () => {
    const features = routeLines([
      { ident: "A", lat: 0, lon: 0, kind: "approach" },
      { ident: "PD231", lat: 0, lon: 1, kind: "missed", hold },
    ]).features;
    const marks = features.filter((f) => f.properties?.holdMark);
    expect(
      marks.map((f) => [f.properties?.holdMark, f.properties?.seg]),
    ).toEqual([
      ["arrow", "missed"],
      ["arrow", "missed"],
      ["course", "missed"],
    ]);
    expect(marks.every((f) => f.geometry.type === "Point")).toBe(true);
    expect(marks.map((f) => f.properties?.text).filter(Boolean)).toEqual([
      "347°",
    ]);
  });

  test("几何点上的等待不画，标记也不出", () => {
    const features = routeLines([
      { ident: "A", lat: 0, lon: 0, kind: "sid" },
      { ident: "", lat: 0, lon: 1, kind: "sid", shape: true, hold },
    ]).features;
    expect(features.some((f) => f.properties?.holdMark)).toBe(false);
  });
});
