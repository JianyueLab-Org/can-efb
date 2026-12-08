/**
 * `lib/contrast.ts` 和 `lib/atc.ts` 的 `facilityTextHex`。字色错了屏幕上只是「有点淡」，
 * 没人会报，所以对比度和挪动的方向、幅度都钉住。转写自 can-ios-kit `MapPaletteTests`。
 */
import { describe, expect, test } from "bun:test";
import {
  contrast,
  legibleHex,
  luminance,
  rgbOf,
  TEXT_CONTRAST,
} from "@/lib/contrast";
import { facilityColor, facilityTextHex } from "@/lib/atc";
import { COLORS } from "@/lib/chartStyle";

const lum = (hex: string) => {
  const rgb = rgbOf(hex);
  if (rgb === null) throw new Error(`读不出 ${hex}`);
  return luminance(rgb);
};

describe("facilityTextHex", () => {
  /** 两套主题的光晕上每种席位都够 4.5:1；本来就够的不动；挪过的只挪到刚好够（不到 4.7:1），认得出是哪种席位。 */
  for (const halo of [COLORS.light.halo, COLORS.dark.halo]) {
    test(`光晕 ${halo} 上每种席位都读得出`, () => {
      const bg = lum(halo);
      for (let facility = 0; facility <= 7; facility++) {
        const original = facilityColor(facility);
        const text = facilityTextHex(facility, halo);
        const before = contrast(lum(original), bg);
        const after = contrast(lum(text), bg);
        expect(after).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        if (before >= TEXT_CONTRAST) {
          expect(text).toBe(original);
        } else {
          expect(after).toBeLessThan(4.7);
        }
      }
    });
  }

  test("浅底往黑挪，深底往白挪；读不出的原样回", () => {
    // ATIS 的琥珀在白底上变深，TWR 的红在深底上变浅。
    expect(lum(facilityTextHex(7, "#ffffff"))).toBeLessThan(
      lum(facilityColor(7)),
    );
    expect(lum(facilityTextHex(4, "#1f2327"))).toBeGreaterThan(
      lum(facilityColor(4)),
    );
    expect(legibleHex("#zzzzzz", "#ffffff")).toBe("#zzzzzz");
  });

  /**
   * 两套光晕上 8 种席位的字色，逐字钉住。can-ios-kit `MapPalette.facilityTextHex` 和
   * can-efb-mobile 地图上的管制标注必须是同一张表：改了这里，那两边一起改。
   */
  test("字色和 can-ios-kit 逐字相同", () => {
    const golden: Record<string, string[]> = {
      "#ffffff": [
        "#76767d", // OBS
        "#248471", // FSS
        "#2c5ad9", // DEL
        "#408620", // GND
        "#d32c00", // TWR
        "#b55f15", // APP
        "#248471", // CTR
        "#927201", // ATIS
      ],
      "#1f2327": [
        "#8b8b93",
        "#2ea78f",
        "#6385e3",
        "#4a9c25",
        "#df6343",
        "#ff861d",
        "#2ea78f",
        "#f0bc01",
      ],
    };
    expect(Object.keys(golden)).toEqual([COLORS.light.halo, COLORS.dark.halo]);
    for (const [halo, expected] of Object.entries(golden)) {
      expect(
        [0, 1, 2, 3, 4, 5, 6, 7].map((f) => facilityTextHex(f, halo)),
      ).toEqual(expected);
    }
  });
});
