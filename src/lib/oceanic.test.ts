import { afterEach, describe, expect, test } from "bun:test";
import type { FeatureCollection } from "geojson";
import { isDenied } from "@/components/map/useLayerNotice";
import {
  OCEANIC_COLORS,
  fetchOceanicTracks,
  formatFlightLevels,
  formatValidity,
  oceanicPopup,
  toOceanicFeatures,
} from "@/lib/oceanic";

/** can-db 的响应：`{data, licence}`，`data` 是要素集合。 */
function body(features: unknown[]) {
  return {
    data: {
      type: "FeatureCollection",
      generatedAt: "2026-12-07T10:00:00Z",
      features,
      meta: {},
    },
    licence: {},
  };
}

const NAT_A = {
  type: "Feature",
  id: "NAT-A-1796630400",
  properties: {
    system: "NAT",
    trackId: "A",
    direction: "west",
    flightLevels: [350, 360, 370],
    validFrom: "2026-12-07T11:30:00Z",
    validTo: "2026-12-07T19:00:00Z",
    tmi: "341",
    route: ["ERAKA", "60N020W", "UNKWN", "58N040W"],
    unresolved: ["UNKWN"],
  },
  geometry: {
    type: "MultiLineString",
    coordinates: [
      [
        [-15, 60],
        [-20, 60],
      ],
      [
        [-40, 58],
        [-50, 57],
      ],
    ],
  },
};

const PACOTS_1 = {
  type: "Feature",
  id: "PACOTS-1-1796630400",
  properties: {
    system: "PACOTS",
    trackId: "1",
    direction: null,
    flightLevels: [],
    validFrom: "2026-12-07T11:30:00Z",
    validTo: "2026-12-07T21:00:00Z",
    tmi: null,
    route: [],
    unresolved: [],
  },
  geometry: {
    type: "LineString",
    coordinates: [
      [170, 40],
      [180, 42],
    ],
  },
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("两套航迹两种颜色", () => {
  test("NAT 和 PACOTS 不同色，和 can-radar 同一对", () => {
    expect(OCEANIC_COLORS.NAT).toBe("#0b8ea0");
    expect(OCEANIC_COLORS.PACOTS).toBe("#e8590c");
  });
});

describe("toOceanicFeatures", () => {
  test("几何原样保留：断开的那几截不被连起来", () => {
    const out = toOceanicFeatures(body([NAT_A]).data as FeatureCollection);
    expect(out.features[0].geometry).toEqual(NAT_A.geometry as never);
  });

  test("属性压平成字符串：MapLibre 点出来的数组是 JSON 串，弹窗读不了", () => {
    const out = toOceanicFeatures(body([NAT_A]).data as FeatureCollection);
    expect(out.features[0].properties).toEqual({
      system: "NAT",
      trackId: "A",
      levels: "FL350 / FL360 / FL370",
      validFrom: "2026-12-07T11:30:00Z",
      validTo: "2026-12-07T19:00:00Z",
    });
  });

  test("没有坐标的航迹不上图（整条都没解析出来）", () => {
    const empty = {
      ...PACOTS_1,
      geometry: { type: "LineString", coordinates: [] },
    };
    const out = toOceanicFeatures(
      body([empty, PACOTS_1]).data as FeatureCollection,
    );
    expect(out.features.map((f) => f.properties?.trackId)).toEqual(["1"]);
  });
});

describe("弹窗文字", () => {
  test("高度层没有就是一条横线", () => {
    expect(formatFlightLevels([])).toBe("—");
    expect(formatFlightLevels([310])).toBe("FL310");
  });

  test("有效时间按 UTC 写，同一天只写一次日期", () => {
    expect(formatValidity("2026-12-07T11:30:00Z", "2026-12-07T19:00:00Z")).toBe(
      "12-07 1130Z – 1900Z",
    );
    expect(formatValidity("2026-12-07T23:00:00Z", "2026-12-08T07:00:00Z")).toBe(
      "12-07 2300Z – 12-08 0700Z",
    );
  });

  test("标题是系统加航迹号，下面两行是高度层和有效时间", () => {
    const [feature] = toOceanicFeatures(
      body([NAT_A]).data as FeatureCollection,
    ).features;
    expect(
      oceanicPopup(feature.properties ?? {}, {
        flightLevels: "高度层",
        valid: "有效时间（UTC）",
      }),
    ).toEqual({
      title: "NAT A",
      system: "NAT",
      rows: [
        ["高度层", "FL350 / FL360 / FL370"],
        ["有效时间（UTC）", "12-07 1130Z – 1900Z"],
      ],
    });
  });
});

describe("fetchOceanicTracks", () => {
  test("拆开信封，画好的要素交回来", async () => {
    let url = "";
    globalThis.fetch = (async (input: string) => {
      url = input;
      return Response.json(body([NAT_A, PACOTS_1]));
    }) as unknown as typeof fetch;
    const out = await fetchOceanicTracks();
    expect(url.startsWith("/api/db/aip/oceanic-tracks")).toBe(true);
    expect(out.features).toHaveLength(2);
  });

  test("401 / 403 抛出来的错误认得出是被拒", async () => {
    for (const status of [401, 403]) {
      globalThis.fetch = (async () =>
        new Response("{}", { status })) as unknown as typeof fetch;
      const error = await fetchOceanicTracks().catch((e: unknown) => e);
      expect(isDenied(error)).toBe(true);
    }
  });

  test("502 不算被拒", async () => {
    globalThis.fetch = (async () =>
      new Response("{}", { status: 502 })) as unknown as typeof fetch;
    const error = await fetchOceanicTracks().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(isDenied(error)).toBe(false);
  });
});
