/**
 * 在线管制标牌的图：机场标牌（`lib/atcTags.ts`）和区域 / 进近标牌的框。
 *
 * 不进 `chartIcons.ts` 那份固定清单：机场标牌按「机场 × 四格 × 主题」组合，事先画不完，
 * 所以样式引用到哪张、MapLibre 的缺图 resolver 来要时才画哪张（`addAtcImage`）。
 * 配色在 `lib/chartStyle.ts` 的 `ATC_LABEL`，格子颜色是 `lib/atc.ts` 的 `FACILITY_COLORS`，
 * 和列表、详情卡同一份。全部按 pixelRatio 2 画：下面的尺寸是 CSS px，画布上乘 2。
 */
import type { Map as MapLibreMap } from "maplibre-gl";
import { FACILITY_COLORS } from "@/lib/atc";
import { parseTagImageId, TAG_CELLS, TAG_FACILITIES } from "@/lib/atcTags";
import { atcBoxImage, ATC_LABEL, type Theme } from "@/lib/chartStyle";
import { contrast, luminance, rgbOf } from "@/lib/contrast";

const RATIO = 2;

/** 机场标牌的版式，CSS px。 */
const TAG = {
  pad: 3,
  radius: 4,
  border: 1,
  /** 上面那行：机场符号加 ICAO。 */
  topRow: 12,
  rowGap: 2,
  cell: 10,
  cellHeight: 9,
  cellGap: 2,
  cellRadius: 1.5,
  glyph: 3.5,
  font: 10,
  cellFont: 7,
};

const FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", system-ui, sans-serif';

function canvas(w: number, h: number): CanvasRenderingContext2D | null {
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  return el.getContext("2d");
}

/** 席位色上写字：白字对比够 3:1 就用白，不够（ATIS 的琥珀）用近黑。 */
function inkOn(fill: string): string {
  const rgb = rgbOf(fill);
  if (rgb === null) return ATC_LABEL.text;
  return contrast(luminance(rgb), 1) >= 3 ? ATC_LABEL.text : "#1b1b1b";
}

/**
 * 机场标牌：深蓝圆角底，上面一行机场符号加 ICAO（白），下面四格 D G T A。亮着的格子
 * 涂席位色，没人的涂 `ATC_LABEL.unlit`、字压暗。`mask` 是四个 0/1。
 */
export function drawAtcTag(
  icao: string,
  mask: string,
  theme: Theme,
): ImageData | null {
  const font = `600 ${TAG.font}px ${FONT_FAMILY}`;

  // 先量字，ICAO 比四格宽时标牌跟着宽。
  const probe = canvas(1, 1);
  if (!probe) return null;
  probe.font = font;
  const textW = probe.measureText(icao).width;
  const glyphW = TAG.glyph * 2 + 3;
  const cellsW = TAG.cell * 4 + TAG.cellGap * 3;
  const innerW = Math.max(cellsW, Math.ceil(glyphW + textW));
  const w = innerW + TAG.pad * 2;
  const h = TAG.pad * 2 + TAG.topRow + TAG.rowGap + TAG.cellHeight;

  const ctx = canvas(Math.ceil(w * RATIO), Math.ceil(h * RATIO));
  if (!ctx) return null;
  ctx.scale(RATIO, RATIO);

  // 底和边。
  ctx.fillStyle = ATC_LABEL.border[theme];
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, TAG.radius);
  ctx.fill();
  ctx.fillStyle = ATC_LABEL.body[theme];
  ctx.beginPath();
  ctx.roundRect(
    TAG.border,
    TAG.border,
    w - TAG.border * 2,
    h - TAG.border * 2,
    TAG.radius - TAG.border,
  );
  ctx.fill();

  // 上面一行：机场符号（航图上有服务的机场：圈外四个刻度）和 ICAO，整体居中。
  const rowW = glyphW + textW;
  const left = (w - rowW) / 2;
  const midY = TAG.pad + TAG.topRow / 2;
  const cx = left + TAG.glyph;
  ctx.strokeStyle = ATC_LABEL.text;
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.arc(cx, midY, TAG.glyph * 0.62, 0, Math.PI * 2);
  for (const [dx, dy] of [
    [0, -1],
    [1, 0],
    [0, 1],
    [-1, 0],
  ]) {
    ctx.moveTo(cx + dx * TAG.glyph * 0.62, midY + dy * TAG.glyph * 0.62);
    ctx.lineTo(cx + dx * TAG.glyph, midY + dy * TAG.glyph);
  }
  ctx.stroke();

  ctx.fillStyle = ATC_LABEL.text;
  ctx.font = font;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText(icao, left + glyphW, midY + 0.5);

  // 下面四格。
  const cellsLeft = (w - cellsW) / 2;
  const cellTop = TAG.pad + TAG.topRow + TAG.rowGap;
  ctx.font = `700 ${TAG.cellFont}px ${FONT_FAMILY}`;
  ctx.textAlign = "center";
  TAG_CELLS.forEach((letter, i) => {
    const lit = mask[i] === "1";
    const fill = lit ? FACILITY_COLORS[TAG_FACILITIES[i]] : ATC_LABEL.unlit;
    const x = cellsLeft + i * (TAG.cell + TAG.cellGap);
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, cellTop, TAG.cell, TAG.cellHeight, TAG.cellRadius);
    ctx.fill();
    ctx.fillStyle = lit ? inkOn(fill) : ATC_LABEL.unlitText;
    ctx.fillText(letter, x + TAG.cell / 2, cellTop + TAG.cellHeight / 2 + 0.5);
  });

  return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
}

/** 区域 / 进近标牌的框，画布像素。四角（`BOX_R`）不拉伸，`content` 是字放进去的那块。 */
const BOX = 24;
const BOX_R = 6;

function drawAtcBox(theme: Theme): ImageData | null {
  const ctx = canvas(BOX, BOX);
  if (!ctx) return null;
  ctx.fillStyle = ATC_LABEL.border[theme];
  ctx.beginPath();
  ctx.roundRect(0, 0, BOX, BOX, BOX_R);
  ctx.fill();
  ctx.fillStyle = ATC_LABEL.body[theme];
  ctx.beginPath();
  ctx.roundRect(RATIO, RATIO, BOX - RATIO * 2, BOX - RATIO * 2, BOX_R - RATIO);
  ctx.fill();
  return ctx.getImageData(0, 0, BOX, BOX);
}

/**
 * 缺图 resolver 里先问这里：是管制标牌的图就画上、注册、回 true；不是回 false，
 * 交回 `registerChartIcons`。已注册的不重画。
 */
export function addAtcImage(map: MapLibreMap, id: string): boolean {
  const boxTheme = (["light", "dark"] as const).find(
    (t) => id === atcBoxImage(t),
  );
  if (boxTheme) {
    const data = map.hasImage(id) ? null : drawAtcBox(boxTheme);
    if (data) {
      map.addImage(id, data, {
        pixelRatio: RATIO,
        stretchX: [[BOX_R, BOX - BOX_R]],
        stretchY: [[BOX_R, BOX - BOX_R]],
        content: [BOX_R, BOX_R, BOX - BOX_R, BOX - BOX_R],
      });
    }
    return true;
  }
  const tag = parseTagImageId(id);
  if (!tag) return false;
  const data = map.hasImage(id)
    ? null
    : drawAtcTag(tag.icao, tag.mask, tag.theme);
  if (data) map.addImage(id, data, { pixelRatio: RATIO });
  return true;
}
