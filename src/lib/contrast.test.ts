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
});
