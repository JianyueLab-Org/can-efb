/**
 * 字色对底色的对比度（WCAG 2）。地图上管制标注的字色由它从席位色推出来
 * （`lib/atc.ts` 的 `facilityTextHex`）。can-ios-kit `MapPalette.legibleHex` 是同一份，
 * 改一边就改另一边：两边的字色要逐字相同（`contrast.test.ts` 钉着那 16 个值）。
 */

/** 正常字号的 WCAG 2 下限。地图标注是 9 到 11 号字。 */
export const TEXT_CONTRAST = 4.5;

/**
 * `hex` 按 sRGB 往黑或白（看哪个和 `background` 对比更大）混，取够得上 `minContrast` 的
 * 最小份额，回 `#rrggbb` 小写。本来就够得上的原样回；读不出的输入也原样回。
 */
export function legibleHex(
  hex: string,
  background: string,
  minContrast = TEXT_CONTRAST,
): string {
  const fg = rgbOf(hex);
  const bg = rgbOf(background);
  if (fg === null || bg === null) return hex;
  const bgLuminance = luminance(bg);
  if (contrast(luminance(fg), bgLuminance) >= minContrast) return hex;
  const target =
    contrast(0, bgLuminance) >= contrast(1, bgLuminance) ? 0x000000 : 0xffffff;
  // 份额 0 时不够；一旦某个份额够了，更大的份额都够，所以在 0...255 上二分找最小的。
  let low = 0;
  let high = 255;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (contrast(luminance(mix(fg, target, mid)), bgLuminance) >= minContrast) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  return `#${mix(fg, target, high).toString(16).padStart(6, "0")}`;
}

/** `#rrggbb` 或 `rrggbb` → 0xRRGGBB；别的写法回 null。 */
export function rgbOf(hex: string): number | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex);
  return m ? parseInt(m[1], 16) : null;
}

/** `a` 往 `b` 走 `share`/255，逐个 sRGB 通道，四舍五入。 */
function mix(a: number, b: number, share: number): number {
  let out = 0;
  for (const shift of [16, 8, 0]) {
    const x = (a >> shift) & 0xff;
    const y = (b >> shift) & 0xff;
    out |= Math.floor((x * (255 - share) + y * share + 127) / 255) << shift;
  }
  return out;
}

/** sRGB 颜色的 WCAG 2 相对亮度。 */
export function luminance(rgb: number): number {
  const channel = (shift: number) => {
    const c = ((rgb >> shift) & 0xff) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
}

/** 两个相对亮度的 WCAG 2 对比度。 */
export function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
