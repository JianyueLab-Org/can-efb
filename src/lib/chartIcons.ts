/**
 * 航图符号和斜线图块，**运行时用 canvas 画出来注册**，不引 sprite 文件。
 *
 * 名字和颜色都来自 `lib/chartStyle.ts`：这里只管形状。两套主题各画一份，颜色画进
 * 图里（细线走 SDF 会被吃掉抗锯齿的那半边）；每个符号先用底色描一圈宽边再画本体，
 * 压在航路线上也读得出来。飞机例外，按 SDF 注册，颜色由 `icon-color` 给。
 *
 * 画布按符号实际大小裁（`Shape.size`），`icon-size` 留在 1 附近。航路代号牌是可拉
 * 伸图（`stretchX` / `stretchY` / `content`），配 `icon-text-fit: both` 随字变宽。
 *
 * 只能在浏览器里跑（要 `document`）。注册了哪些名字由 `chartStyle.test.ts` 对着
 * `allImageIds()` 钉住。
 */
import type { Map as MapLibreMap } from "maplibre-gl";
import {
  AIRSPACE,
  AIRCRAFT_ICON,
  COLORS,
  HOLD_ARROW_ICON,
  OWN_WEDGE_ICON,
  PATTERNS,
  SHIELDS,
  themedImage,
  type Pattern,
  type Shield,
  type Theme,
  type ThemedIcon,
} from "@/lib/chartStyle";

/** 底色描边比本体宽多少（画布像素）。 */
const HALO = 3;

type Pass = { color: string; grow: number };
/** `c` 是画布中心。 */
type Draw = (ctx: CanvasRenderingContext2D, pass: Pass, c: number) => void;

function canvas(w: number, h = w): CanvasRenderingContext2D | null {
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  return el.getContext("2d");
}

/** 先画一遍加宽的底色，再画本体。 */
function render(shape: Shape, color: string, halo: string): ImageData | null {
  const ctx = canvas(shape.size);
  if (!ctx) return null;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const c = shape.size / 2;
  shape.draw(ctx, { color: halo, grow: HALO }, c);
  shape.draw(ctx, { color, grow: 0 }, c);
  return ctx.getImageData(0, 0, shape.size, shape.size);
}

function strokePath(ctx: CanvasRenderingContext2D, p: Pass, width: number) {
  ctx.strokeStyle = p.color;
  ctx.lineWidth = width + p.grow;
  ctx.stroke();
}

/** 填充；底色那一遍额外描一圈，让填充的形状也有边。 */
function fillPath(ctx: CanvasRenderingContext2D, p: Pass) {
  ctx.fillStyle = p.color;
  ctx.fill();
  if (p.grow) strokePath(ctx, p, 0);
}

function dot(
  ctx: CanvasRenderingContext2D,
  p: Pass,
  x: number,
  y: number,
  r: number,
) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  fillPath(ctx, p);
}

/** 正六边形的顶点，平顶（VOR 的画法）。 */
function hexagon(c: number, r: number): [number, number][] {
  return Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i;
    return [c + r * Math.cos(a), c + r * Math.sin(a)];
  });
}

function polygon(ctx: CanvasRenderingContext2D, pts: [number, number][]) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

/** TACAN 的三块"耳朵"：隔一条边向外伸出一块。 */
function tacanLobes(
  ctx: CanvasRenderingContext2D,
  p: Pass,
  c: number,
  r: number,
) {
  const hex = hexagon(c, r);
  for (const i of [0, 2, 4]) {
    const [x1, y1] = hex[i];
    const [x2, y2] = hex[(i + 1) % 6];
    const mx = (x1 + x2) / 2 - c;
    const my = (y1 + y2) / 2 - c;
    const len = Math.hypot(mx, my);
    const ox = (mx / len) * 3;
    const oy = (my / len) * 3;
    polygon(ctx, [
      [x1, y1],
      [x2, y2],
      [x2 + ox, y2 + oy],
      [x1 + ox, y1 + oy],
    ]);
    fillPath(ctx, p);
  }
}

function ring(
  ctx: CanvasRenderingContext2D,
  p: Pass,
  c: number,
  r: number,
  width: number,
) {
  ctx.beginPath();
  ctx.arc(c, c, r, 0, Math.PI * 2);
  strokePath(ctx, p, width);
}

/** 画布边长（画布像素，pixelRatio 2，一半就是 CSS px），贴着符号加底色描边裁。 */
type Shape = { size: number; draw: Draw };

const SHAPES: Record<ThemedIcon, Shape> = {
  // 航路点：空心三角，重心在画布中心。
  waypoint: {
    size: 18,
    draw: (ctx, p, c) => {
      const r = 5.6;
      polygon(
        ctx,
        [90, 210, 330].map((deg): [number, number] => {
          const a = (deg * Math.PI) / 180;
          return [c + r * Math.cos(a), c - r * Math.sin(a)];
        }),
      );
      strokePath(ctx, p, 1.6);
    },
  },
  // VOR：六边形加中心点。
  vor: {
    size: 22,
    draw: (ctx, p, c) => {
      polygon(ctx, hexagon(c, 7));
      strokePath(ctx, p, 1.6);
      dot(ctx, p, c, c, 1.3);
    },
  },
  // VOR/DME：六边形套在方框里。
  vordme: {
    size: 24,
    draw: (ctx, p, c) => {
      ctx.beginPath();
      ctx.rect(c - 8.5, c - 8.5, 17, 17);
      strokePath(ctx, p, 1.4);
      polygon(ctx, hexagon(c, 6.5));
      strokePath(ctx, p, 1.4);
      dot(ctx, p, c, c, 1.2);
    },
  },
  // 单独的 DME：方框加中心点。
  dme: {
    size: 20,
    draw: (ctx, p, c) => {
      ctx.beginPath();
      ctx.rect(c - 6.5, c - 6.5, 13, 13);
      strokePath(ctx, p, 1.6);
      dot(ctx, p, c, c, 1.3);
    },
  },
  // TACAN：三块耳朵加中心点，不画六边形的其余三条边。
  tacan: {
    size: 24,
    draw: (ctx, p, c) => {
      tacanLobes(ctx, p, c, 6.5);
      dot(ctx, p, c, c, 1.3);
    },
  },
  // VORTAC：完整六边形加三块耳朵。
  vortac: {
    size: 24,
    draw: (ctx, p, c) => {
      polygon(ctx, hexagon(c, 6.5));
      strokePath(ctx, p, 1.4);
      tacanLobes(ctx, p, c, 6.5);
      dot(ctx, p, c, c, 1.2);
    },
  },
  // NDB：中心一个点，外面两圈小点。
  ndb: {
    size: 26,
    draw: (ctx, p, c) => {
      dot(ctx, p, c, c, 1.8);
      for (const [radius, count, r] of [
        [5.5, 10, 0.85],
        [9.5, 16, 0.8],
      ] as const) {
        for (let i = 0; i < count; i++) {
          const a = ((Math.PI * 2) / count) * i;
          dot(ctx, p, c + radius * Math.cos(a), c + radius * Math.sin(a), r);
        }
      }
    },
  },
  // 认不出台型的：一个圈加中心点，不冒充任何一种。
  navaid: {
    size: 20,
    draw: (ctx, p, c) => {
      ring(ctx, p, c, 5.5, 1.5);
      dot(ctx, p, c, c, 1.2);
    },
  },
  // 主要机场：实心圆。
  "apt-major": {
    size: 18,
    draw: (ctx, p, c) => dot(ctx, p, c, c, 5),
  },
  // 其余机场：空心圆。
  "apt-minor": {
    size: 18,
    draw: (ctx, p, c) => ring(ctx, p, c, 4.2, 1.8),
  },
};

/**
 * 代号牌：圆角矩形，外圈一道底色边。画布像素，pixelRatio 2。四角（`r`）不拉伸，
 * 中间那一段横竖都能拉；`content` 是字放进去的那块。
 */
const SHIELD_W = 20;
const SHIELD_H = 18;
const SHIELD_R = 5;

function shield(fill: string, halo: string): ImageData | null {
  const ctx = canvas(SHIELD_W, SHIELD_H);
  if (!ctx) return null;
  const box = (inset: number) => {
    ctx.beginPath();
    ctx.roundRect(
      inset,
      inset,
      SHIELD_W - inset * 2,
      SHIELD_H - inset * 2,
      SHIELD_R - inset,
    );
  };
  ctx.fillStyle = halo;
  box(0);
  ctx.fill();
  ctx.fillStyle = fill;
  box(1.5);
  ctx.fill();
  return ctx.getImageData(0, 0, SHIELD_W, SHIELD_H);
}

type ImageOptions = NonNullable<Parameters<MapLibreMap["addImage"]>[2]>;

const SHIELD_OPTIONS: ImageOptions = {
  stretchX: [[SHIELD_R, SHIELD_W - SHIELD_R]] as [number, number][],
  stretchY: [[SHIELD_R, SHIELD_H - SHIELD_R]] as [number, number][],
  content: [3, 3, SHIELD_W - 3, SHIELD_H - 3] as [
    number,
    number,
    number,
    number,
  ],
};

/** 45° 斜线图块，无缝平铺。 */
function hatch(color: string, spacing: number): ImageData | null {
  const { tile, lineWidth } = AIRSPACE.hatch;
  const ctx = canvas(tile);
  if (!ctx) return null;
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "square";
  ctx.beginPath();
  for (let k = -tile; k <= tile * 2; k += spacing) {
    ctx.moveTo(k, tile);
    ctx.lineTo(k + tile, 0);
  }
  ctx.stroke();
  return ctx.getImageData(0, 0, tile, tile);
}

/** 左右对称的轮廓：给右半边（从机头往机尾），按中线 `cx` 镜像补出左半边。 */
function mirrored(
  cx: number,
  right: readonly (readonly [number, number])[],
): [number, number][] {
  const left = [...right]
    .reverse()
    .filter(([x]) => x !== cx)
    .map(([x, y]) => [2 * cx - x, y] as [number, number]);
  return [...right.map(([x, y]) => [x, y] as [number, number]), ...left];
}

/**
 * 飞机：客机俯视轮廓（机身、后掠机翼、平尾），机头朝上（航向 0）。按距离场画（见
 * `HOLD_ARROW` 的说明），`sdf: true`，靠 `icon-color` 着色、`icon-halo-*` 描边。
 *
 * 尺寸以 CSS 像素算（`pixelRatio` 2）：1 倍时长 28、翼展 26，四周至少留 3 像素给描边。
 * 第一版是 11 CSS 像素的实心三角标成 SDF，地图上只剩三四个像素的一团。
 */
export const AIRCRAFT_SHAPE = {
  pixelRatio: 2,
  width: 72,
  height: 72,
  /** 图片像素，y 向下。右半边从机头到机尾，左半边镜像。 */
  polygon: mirrored(36, [
    [36, 8],
    [39, 12],
    [40, 18],
    [40, 27],
    [62, 41],
    [62, 45],
    [40, 39],
    [39, 54],
    [49, 60],
    [49, 63],
    [37, 61],
    [36, 64],
  ]),
} as const;

/**
 * 自己的航向楔：窄头在底部正中（`icon-anchor: bottom` 压在飞机上），往上张开，照
 * 航向转。宽 14、长 70 CSS 像素，四周留 3 像素给描边。距离场，`sdf: true`。
 */
export const OWN_WEDGE = {
  pixelRatio: 2,
  width: 40,
  height: 152,
  polygon: [
    [6, 6],
    [34, 6],
    [20, 146],
  ] as [number, number][],
} as const;

/**
 * 等待航线的方向箭头：朝北的实心等腰三角形，压在线上，和线同色。
 *
 * **按真正的距离场画，不是画一个实心形状再标 SDF。** MapLibre 把 SDF 图的 alpha 当成
 * 到边的距离读：0.75 是边，往外每 1/8 是一个 CSS 像素（`symbol_sdf` 着色器的
 * `SDF_PX`）。实心形状的 alpha 在边上一像素之内从 1 掉到 0，于是本体被抗锯齿削掉一圈、
 * 描边（`icon-halo-*`）没有地方画 —— 第一版 16 像素的画布在地图上只剩三四个像素的一点。
 * 这里逐像素算到三角形的有符号距离，按那个刻度写 alpha。
 *
 * 尺寸以 CSS 像素算（`pixelRatio` 2）：长 13、宽 8，约是等待线宽的三倍；四周各留 3
 * 像素给描边。
 */
export const HOLD_ARROW = {
  pixelRatio: 2,
  /** 画布边长，图片像素。 */
  size: 38,
  /** 三角形，图片像素，y 向下，尖朝上：尖、右底角、左底角。 */
  polygon: [
    [19, 6],
    [27, 32],
    [11, 32],
  ] as [number, number][],
} as const;

/** 点到线段的距离。 */
function segmentDistance(
  px: number,
  py: number,
  [ax, ay]: readonly [number, number],
  [bx, by]: readonly [number, number],
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(
    0,
    Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)),
  );
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

type SdfImage = { width: number; height: number; data: Uint8ClampedArray };

/**
 * 多边形的距离场，RGBA（白色，alpha 是距离）。纯函数，测试直接读它。
 *
 * alpha = 0.75 − d / 8，d 是像素中心到边的有符号距离（CSS 像素，里面为负）。
 */
export function sdfPolygonImage({
  width,
  height,
  pixelRatio,
  polygon,
}: {
  width: number;
  height: number;
  pixelRatio: number;
  polygon: readonly (readonly [number, number])[];
}): SdfImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      let inside = false;
      let d = Infinity;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i];
        const [xj, yj] = polygon[j];
        if (
          yi > py !== yj > py &&
          px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
        ) {
          inside = !inside;
        }
        d = Math.min(d, segmentDistance(px, py, polygon[i], polygon[j]));
      }
      const css = (inside ? -d : d) / pixelRatio;
      const o = (y * width + x) * 4;
      data[o] = data[o + 1] = data[o + 2] = 255;
      data[o + 3] = Math.round((0.75 - css / 8) * 255);
    }
  }
  return { width, height, data };
}

/** 等待箭头的距离场。 */
export function holdArrowImage(): SdfImage {
  const { size, polygon, pixelRatio } = HOLD_ARROW;
  return sdfPolygonImage({ width: size, height: size, pixelRatio, polygon });
}

/** 注册 `allImageIds()` 里的每一张图。重复调用无害。 */
export function registerChartIcons(map: MapLibreMap): void {
  const add = (
    id: string,
    data:
      | ImageData
      | { width: number; height: number; data: Uint8ClampedArray }
      | null,
    options: ImageOptions = {},
  ) => {
    if (!data || map.hasImage(id)) return;
    map.addImage(id, data, { pixelRatio: 2, ...options });
  };

  add(AIRCRAFT_ICON, sdfPolygonImage(AIRCRAFT_SHAPE), {
    sdf: true,
    pixelRatio: AIRCRAFT_SHAPE.pixelRatio,
  });
  add(OWN_WEDGE_ICON, sdfPolygonImage(OWN_WEDGE), {
    sdf: true,
    pixelRatio: OWN_WEDGE.pixelRatio,
  });
  add(HOLD_ARROW_ICON, holdArrowImage(), {
    sdf: true,
    pixelRatio: HOLD_ARROW.pixelRatio,
  });

  for (const theme of ["light", "dark"] as Theme[]) {
    const c = COLORS[theme];
    const colorOf: Record<ThemedIcon, string> = {
      waypoint: c.waypoint,
      vor: c.navaid,
      vordme: c.navaid,
      dme: c.navaid,
      tacan: c.navaid,
      vortac: c.navaid,
      ndb: c.ndb,
      navaid: c.navaid,
      "apt-major": c.airport,
      "apt-minor": c.airport,
    };
    for (const [key, shape] of Object.entries(SHAPES) as [
      ThemedIcon,
      Shape,
    ][]) {
      add(themedImage(key, theme), render(shape, colorOf[key], c.halo));
    }
    const shields: Record<Shield, ImageData | null> = {
      "shield-rnav": shield(c.shieldRnav, c.halo),
      "shield-conv": shield(c.shieldConv, c.halo),
    };
    for (const key of SHIELDS) {
      add(themedImage(key, theme), shields[key], SHIELD_OPTIONS);
    }
    const patterns: Record<Pattern, ImageData | null> = {
      "hatch-restricted": hatch(c.restricted, AIRSPACE.hatch.spacing),
      "hatch-prohibited": hatch(c.prohibited, AIRSPACE.prohibitedSpacing),
    };
    for (const [key, data] of Object.entries(patterns) as [
      Pattern,
      ImageData | null,
    ][]) {
      add(themedImage(key, theme), data);
    }
  }
}

/** 这个模块会注册的全部图片名（给测试对照 `allImageIds()`）。 */
export function registeredImageIds(): string[] {
  const out: string[] = [AIRCRAFT_ICON, HOLD_ARROW_ICON, OWN_WEDGE_ICON];
  for (const theme of ["light", "dark"] as Theme[]) {
    for (const key of Object.keys(SHAPES) as ThemedIcon[]) {
      out.push(themedImage(key, theme));
    }
    for (const key of PATTERNS) out.push(themedImage(key, theme));
    for (const key of SHIELDS) out.push(themedImage(key, theme));
  }
  return out;
}
