/**
 * 航图的整份样式：颜色、线宽、字号、图标尺寸、各类要素从哪一级缩放出现、空域的填
 * 充和斜线、标注的先后。**改地图外观只改这个文件**，`RouteMap.vue` 只读它。
 *
 * ## 怎么改
 *
 * - 颜色：`COLORS`，浅色和夜间**各写一份**，不做反色。语义色（航线的品红、禁区的
 *   红、RNAV 代号牌的蓝、情报区的绿）两套同一个色相，只调明度。浅色照 Jeppesen
 *   高低空航路图：白陆地、浅蓝海、低饱和。
 * - 出现时机：`ZOOM`。一个门槛只在这里写一次，取数门槛（`useChartLayers.ts`）也读它。
 * - 粗细和字号：`WIDTH` / `TEXT` / `ICON`。形如 `[[6, 0.7], [9, 1.4]]` 的是「缩放 →
 *   值」的锚点，中间线性插值，两头取端点值。
 * - 空域：`AIRSPACE`。
 * - 标注谁压谁：`buildStyle` 里图层的**顺序**。MapLibre 先放上面的图层，所以越靠后
 *   的标注优先级越高；同一层里再按 `symbol-sort-key` 排（小的先放）。
 *
 * ## 主题切换不靠清单
 *
 * `themedProperties(theme, routeLegs, routeAirports)` 把 `buildStyle` 里每个图层的
 * filter 和每个 paint / layout 属性都列出来，`RouteMap` 逐个对比、有变化才设。计划
 * 高亮（`onRouteOf`）和起降机场让名字（`routeAirports`）走同一条路。新加的图层自动跟着换主题 —— 以前
 * 是手写一份 `setPaintProperty` 清单，加层时漏登记过两次。
 *
 * ## 校验
 *
 * `bun run check:style` 把两套主题各建一次，交给 MapLibre 自己的校验器；
 * `chartStyle.test.ts` 钉住图层顺序、两套主题结构一致、引用的图片都有人注册。
 * 表达式写错在构建期不报错，只在浏览器里让整层不画，所以这两道必须过。
 */
import type { StyleSpecification } from "maplibre-gl";
import type { Feature, FeatureCollection } from "geojson";
import type { NavaidClass } from "@/lib/aip";
import { GROUND_MIN_ZOOM } from "@/lib/ground";
import { FACILITY_COLORS, facilityTextHex } from "@/lib/atc";
import { tagImageExpression } from "@/lib/atcTags";
import { altitudeRamp } from "@/lib/traffic";
import { legibleHex } from "@/lib/contrast";
import {
  WEATHER_MAX_ZOOM,
  WEATHER_SOURCE,
  WEATHER_TILE_URL,
} from "@/lib/weather";
import { OCEANIC_COLORS } from "@/lib/oceanic";
import type { PlanPointsOnChart } from "@/lib/routeGeometry";
import {
  VFR_DEM_MAX_ZOOM,
  VFR_DEM_SOURCE,
  VFR_GROUND_MAX_ZOOM,
  VFR_GROUND_SOURCE,
  vfrTileUrl,
} from "@/lib/vfrGround";

export type Theme = "light" | "dark";

// ---------------------------------------------------------------- 颜色

export interface ColorRoles {
  /* 底图。浅色是白陆地、浅蓝海；夜间是深灰，不是黑。 */
  ocean: string;
  land: string;
  landLine: string;
  /** 国界，虚线。 */
  border: string;
  grid: string;
  /** 经纬网的度数标注。 */
  gridLabel: string;
  /** 次要标注（地面代号）的文字。其余标注用各自要素的颜色。 */
  textMuted: string;
  /** 标注和符号的描边，取陆地色，让字从线上"挖"出来。 */
  halo: string;
  /* 航路按层级分：高空蓝灰、低空灰，线宽也不同。 */
  airwayHigh: string;
  airwayLow: string;
  /* 航路代号牌：RNAV 蓝底、常规深底（夜间浅底），字色各一。 */
  shieldRnav: string;
  shieldRnavText: string;
  shieldConv: string;
  shieldConvText: string;
  /** 计划航线的航路段。品红一族，和空域的红分开。 */
  route: string;
  /** 计划航线的离场、进场、进近段。 */
  routeSid: string;
  routeStar: string;
  routeApproach: string;
  routeCasing: string;
  /** 计划航线上的点和点名。 */
  marker: string;
  waypoint: string;
  navaid: string;
  ndb: string;
  airport: string;
  /* 空域。 */
  ctr: string;
  app: string;
  restricted: string;
  prohibited: string;
  danger: string;
  fir: string;
  mora: string;
  /* 自己那架和它的航迹。在线机组按高度色带（`lib/traffic.ts`），管制按席位色
   * （`lib/atc.ts`），都不在这里。 */
  own: string;
  ownTrack: string;
  /* 机场地面，放大后才有。 */
  groundRunway: string;
  groundTaxiway: string;
  groundApron: string;
  groundStand: string;
  groundHold: string;
  /** 跑道上的油漆标志。 */
  groundMarking: string;
  /* VFR 地面底图（`lib/vfrGround.ts`）。地形着色四档自低到高，晕渲的影和光，地物。 */
  reliefLow: string;
  reliefMid: string;
  reliefHigh: string;
  reliefPeak: string;
  hillShadow: string;
  hillHighlight: string;
  vfrForest: string;
  vfrUrban: string;
  vfrWaterLine: string;
  vfrRoad: string;
  vfrRoadMajor: string;
  vfrRail: string;
  vfrPower: string;
  vfrAeroway: string;
  vfrPlace: string;
}

export const COLORS: Record<Theme, ColorRoles> = {
  light: {
    ocean: "#dbeaf5",
    land: "#ffffff",
    landLine: "#a9bccb",
    border: "#b4bdc4",
    grid: "#c3d2de",
    gridLabel: "#6f8799",
    textMuted: "#5d6a73",
    halo: "#ffffff",
    airwayHigh: "#7890a8",
    airwayLow: "#a3aaaf",
    shieldRnav: "#1f63ad",
    shieldRnavText: "#ffffff",
    shieldConv: "#2b3035",
    shieldConvText: "#ffffff",
    // 计划航线按段分色：航路段是航电品红，离场紫、进场绿、进近橙。深浅两套同色相，
    // 只调明度。
    route: "#c8189f",
    routeSid: "#7a3fc9",
    routeStar: "#3f9a3a",
    routeApproach: "#d9751c",
    routeCasing: "#ffffff",
    marker: "#5b1f6b",
    waypoint: "#3d4850",
    navaid: "#27435a",
    ndb: "#7b3f73",
    airport: "#1f6fbf",
    ctr: "#5f7f98",
    app: "#2f8a78",
    restricted: "#c2185b",
    prohibited: "#d32f2f",
    danger: "#ad1457",
    fir: "#3aa468",
    mora: "#3d7a48",
    own: "#c2187a",
    ownTrack: "#c2187a",
    groundRunway: "#4a5761",
    groundTaxiway: "#9aa6ae",
    groundApron: "#d3d9dd",
    groundStand: "#7f8b93",
    groundHold: "#c2185b",
    groundMarking: "#ffffff",
    reliefLow: "#f4f1e6",
    reliefMid: "#e6dcc0",
    reliefHigh: "#d2bf94",
    reliefPeak: "#b9a27a",
    hillShadow: "#5c5547",
    hillHighlight: "#ffffff",
    vfrForest: "#d8e8c8",
    vfrUrban: "#ece4dc",
    vfrWaterLine: "#8fb8d8",
    vfrRoad: "#c9a77a",
    vfrRoadMajor: "#d27a4a",
    vfrRail: "#6b6b6b",
    vfrPower: "#9b6bb5",
    vfrAeroway: "#d9d3e6",
    vfrPlace: "#3a3a3a",
  },
  dark: {
    ocean: "#16191c",
    land: "#1f2327",
    landLine: "#3b4249",
    border: "#4a535b",
    grid: "#30373d",
    gridLabel: "#7f8c97",
    textMuted: "#9aa5ad",
    halo: "#1f2327",
    airwayHigh: "#8ea3b6",
    airwayLow: "#6c757c",
    shieldRnav: "#3a74b5",
    shieldRnavText: "#f2f6fa",
    shieldConv: "#b9c1c8",
    shieldConvText: "#16191c",
    route: "#ff4fd8",
    routeSid: "#b48cff",
    routeStar: "#7fd47a",
    routeApproach: "#ffa24d",
    routeCasing: "#16191c",
    marker: "#f0c9f7",
    waypoint: "#c3cbd1",
    navaid: "#c6d4df",
    ndb: "#d69bcb",
    airport: "#6aa9e6",
    ctr: "#86a5bd",
    app: "#5fc0aa",
    restricted: "#f06292",
    prohibited: "#ff6b6b",
    danger: "#f48fb1",
    fir: "#57b983",
    mora: "#6fbf7c",
    own: "#ff5fb8",
    ownTrack: "#ff5fb8",
    groundRunway: "#d0d7dc",
    groundTaxiway: "#7e8a93",
    groundApron: "#343b41",
    groundStand: "#9aa6ae",
    groundHold: "#f06292",
    groundMarking: "#ffffff",
    reliefLow: "#23272a",
    reliefMid: "#2b2e2c",
    reliefHigh: "#353530",
    reliefPeak: "#423e36",
    hillShadow: "#000000",
    hillHighlight: "#3a4148",
    vfrForest: "#1f2a22",
    vfrUrban: "#2c2a2b",
    vfrWaterLine: "#2f4a60",
    vfrRoad: "#6b5a44",
    vfrRoadMajor: "#a2603a",
    vfrRail: "#8a8a8a",
    vfrPower: "#8a6aa0",
    vfrAeroway: "#2e2c38",
    vfrPlace: "#cfd6db",
  },
};

// ---------------------------------------------------------------- 缩放门槛

/**
 * 各类要素从哪一级缩放开始画。**取数门槛也读这里**（`useChartLayers.ts` 的
 * `loadForZoom`），两边不会分叉。
 *
 * 照 Jeppesen 高低空航路图：比例尺 50 NM 左右（z5–6）就是整张航路网、每个点都有
 * 名字。放得下几个由 MapLibre 的避让决定，不靠门槛往后推。
 *
 * **写进 `filter` 的门槛必须是整数**（`airwaysLow`、`minorNavaids`、
 * `minorNavaidLabels`、`airportAll`、`airportAllLabels`、`runwayLines`）：filter 里
 * 的 `["zoom"]` 按瓦片的整数级求值，5.5 在 z5.9 上仍然不成立。`minzoom` 和 paint
 * 里的可以是小数。`chartStyle.test.ts` 钉着。
 */
export const ZOOM = {
  /** 细一档的国界从这里画，细节底图从这里开始取。 */
  borders: 4,
  /** 细一档的陆地从这里画，50m 海岸线到这里交棒。 */
  landDetail: 5,
  firLabels: 4,
  /** 经纬网：10° 一直画，5° 和 1° 从这两级加上。 */
  grid5: 4,
  grid1: 6,

  /** 主要机场（最长跑道 ≥ `MAJOR_AIRPORT_MIN_RUNWAY_M`）的符号。机场和跑道数据从这里开始取。 */
  airportMajor: 4,
  airportMajorLabels: 5,
  /** 其余机场的符号和代号。 */
  airportAll: 6,
  airportAllLabels: 6,
  /** 跑道线接替机场符号（有跑道数据的机场）。 */
  runwayLines: 9,
  runwayLabels: 11,

  /** 高空航路（高空和两层都有的）。计划航线在这一级把航路段交给航路网高亮。 */
  airwaysHigh: 5,
  /** 只属于低空的航路。 */
  airwaysLow: 5,
  /** 航路代号牌。计划航线的沿线代号在这一级交棒。 */
  airwayLabels: 5,

  /** VOR、VOR/DME、VORTAC、TACAN，符号和识别码。 */
  vor: 5,
  vorLabels: 5,
  /** 导航台标注从识别码换成「台名 D 频率 识别码」。 */
  navaidFullLabels: 7,
  /** NDB、单独的 DME、认不出的台。 */
  minorNavaids: 6,
  minorNavaidLabels: 6,
  /** 航路点（空心三角）和点名。 */
  waypoints: 5,
  waypointLabels: 5,
  /** 禁区、限制区、危险区。CTR / APP 不设门槛，开了就画。 */
  specialUse: 5,
  /**
   * 禁区、限制区的斜线从这一级起画，以下只画边线。全国视野里一片红斜线压着品红的计划
   * 航线和航路，读不出线；放大到 z7（约 25 NM 比例尺）时区域已经大到斜线不糊。
   */
  specialUseHatch: 7,

  airspaceLabels: 5,
  /** Grid MORA。一度格在 z5.5 是 64px，再小数字排不下，避让会丢掉一半格子。 */
  mora: 5.5,
  routeAirwayLabels: 4,
  /**
   * 等待航线的方向箭头、正中的入航航向。一个标准等待约 4 × 2.4 NM：z9 上三十来个像素
   * 长，两支箭头放得下；圈里要到 z10 才有三十像素宽，放得下 `263°`。
   */
  holdArrows: 9,
  holdCourses: 10,
  atcAreaLabels: 4,
  trafficLabels: 7,
  /** 机场地面（`lib/ground.ts`）。 */
  ground: GROUND_MIN_ZOOM,
} as const;

/** 最长跑道不短于这么多米的机场算主要机场，低缩放下只画它们。 */
export const MAJOR_AIRPORT_MIN_RUNWAY_M = 2500;

// ---------------------------------------------------------------- 线宽、字号、图标

/** 缩放锚点：`[缩放, 值]`。 */
export type Stops = readonly (readonly [number, number])[];

export const WIDTH = {
  landOutline: 0.6,
  landDetailOutline: 0.7,
  border: 0.8,
  grid: 0.4,
  fir: 1.2,
  /** 大洋航迹（`lib/oceanic.ts`）。 */
  oceanic: [
    [2, 1.4],
    [8, 2.4],
  ],
  atcArea: 1.6,
  /** 进近的范围圈（找不到进近多边形时的替身），can-radar 的 `rangeStyle`。 */
  atcRange: 1,
  ctr: 0.9,
  /** 限制区、禁区、危险区的边线。 */
  sua: 1.5,
  /** 高空航路。和 `airwayOnRoute` 必须是同一组缩放锚点。 */
  airwayHigh: [
    [5.5, 0.5],
    [8, 0.9],
    [12, 1.6],
  ],
  /** 计划走过的航段，就地加粗。 */
  airwayOnRoute: [
    [5.5, 2.6],
    [8, 3.2],
    [12, 4],
  ],
  airwayLow: [
    [6, 0.5],
    [12, 1.2],
  ],
  /** 航段两端让给定位点的那 1 NM 虚线（`toAirwayLines` 的 `stub`），比实线细。 */
  airwayStub: [
    [6, 0.5],
    [12, 0.9],
  ],
  route: [
    [3, 2],
    [8, 3.4],
  ],
  routeMissed: [
    [3, 1.5],
    [8, 2.4],
  ],
  holdCasing: [
    [3, 3],
    [8, 4.6],
  ],
  routeCasing: [
    [3, 4],
    [8, 6.5],
  ],
  ownTrack: [
    [4, 1.5],
    [10, 2.5],
  ],
} as const;

/** 透明度，缩小时航路网淡下去而不是消失。和对应的线宽同一组锚点。 */
export const OPACITY = {
  airwayHigh: [
    [5.5, 0.75],
    [8, 0.95],
    [12, 0.95],
  ],
  airwayOnRoute: [
    [5.5, 1],
    [8, 1],
    [12, 1],
  ],
  airwayLow: [
    [6, 0.75],
    [10, 0.95],
  ],
  /** 那 1 NM 虚线淡一些：它只是把线接进点里，不该和实线抢眼。 */
  airwayStub: [
    [6, 0.45],
    [10, 0.6],
  ],
  ownTrack: 0.85,
  /**
   * 专注航路（`StyleOptions.routeFocus`）时，计划以外的航路、代号牌和航路点乘上这个
   * 系数：还看得出网在那儿，但不和品红的计划线抢。
   */
  focusDim: 0.3,
} as const;

export const TEXT = {
  font: ["Noto Sans Regular"],
  airportMajor: [
    [5, 10],
    [11, 13],
  ],
  /** 和 `airportMajor` 同一组缩放锚点。 */
  airportMinor: [
    [5, 9],
    [11, 12],
  ],
  navaid: 9.5,
  waypoint: 8.5,
  /** 代号牌里的字。 */
  airway: 8.5,
  fir: 10,
  oceanic: 11,
  grid: 9,
  airspace: 9,
  mora: 11,
  runway: 12,
  groundWay: 10,
  groundArea: 11,
  groundSpot: 10,
  atc: 10,
  traffic: 9,
  own: 11,
  route: 10,
  holdCourse: 14,
  haloWidth: 1.4,
} as const;

/**
 * 图标按实际大小画（`chartIcons.ts`，pixelRatio 2，画布边长的一半就是 CSS px），
 * `icon-size` 留在 1 附近：缩小重采样会把细线糊掉。画布贴着符号裁，标注层那份透明
 * 图标的碰撞框才不会比符号大一圈。
 */
export const ICON = {
  airportMajor: [
    [4, 0.85],
    [8, 1.1],
  ],
  /** 和 `airportMajor` 同一组缩放锚点。 */
  airportMinor: [
    [4, 0.85],
    [8, 1],
  ],
  navaid: 1,
  waypoint: 1,
  /** 等待的方向箭头（`chartIcons.ts` 的 `HOLD_ARROW`：1 倍时长 13、宽 8 CSS 像素）。 */
  holdArrow: [
    [9, 0.8],
    [11, 1],
  ],
  /** 标注离符号中心多少 em。 */
  labelOffset: 0.8,
} as const;

/**
 * 航路代号牌：圆角矩形随字拉伸（`icon-text-fit: both`），图片按主题和种类各一张，
 * 画法和可拉伸区在 `chartIcons.ts`。`padding` 是字外留白，CSS px，上右下左。
 */
export const SHIELD = {
  padding: [1, 2.5, 1, 2.5],
} as const;

/**
 * 在线管制的标牌，照 Navigraph 在线图的样子：深蓝底白字。
 *
 * - 区域 / 进近的标牌是一个随字拉伸的圆角框（`atcBoxImage`，`icon-text-fit: both`），
 *   `padding` 是字外留白，CSS px，上右下左。
 * - 区域标牌底下那行情报区代号是大号绿字（`firName`、`firNameSize`）。
 * - 机场标牌（`lib/atcTags.ts`）的底色按主题（`body`），格子没人时是 `unlit`。
 *
 * 图片都不在 `allImageIds` 里：`components/map/atcTagImage.ts` 在缺图 resolver 来要
 * 时按名字现画。
 */
export const ATC_LABEL = {
  padding: [4, 8, 4, 8],
  text: "#ffffff",
  body: { light: "#16324f", dark: "#13263b" },
  border: { light: "#0b1f33", dark: "#3b5f86" },
  unlit: "#3a3f45",
  unlitText: "#8a9199",
  firName: "#3aa57a",
  firNameSize: 18,
} as const;

/** 区域 / 进近标牌的框，按主题各一张（颜色取 `ATC_LABEL` 的 body / border）。 */
export function atcBoxImage(theme: Theme): string {
  return `atc-box:${theme}`;
}

/**
 * 点得中的管制图层：机场标牌、席位点、点的标注、范围的标注、范围本身。范围圈不在
 * 里面 —— can-radar 的圈也不接点击，它只是"大概在这一带"。`RouteMap` 按这份认点击。
 */
export const ATC_STATION_LAYERS = [
  "atc-tags",
  "atc",
  "atc-labels",
  "atc-area-labels",
  "atc-area-fill",
] as const;

// ---------------------------------------------------------------- 空域

/**
 * 空域的填充和斜线。类别来自 `lib/aip.ts` 的 `airspaceClass`（那里有 can-db 取值
 * 到类别的映射表）。
 *
 * - 区域、进近：半透明平涂，实线边。
 * - 限制区、禁区：斜线填充 + 实线边。
 * - 危险区：虚线边 + 淡平涂，不加斜线。
 */
export const AIRSPACE = {
  fillOpacity: { ctr: 0.05, app: 0.06, danger: 0.1, other: 0.05 },
  /** 有人上席的区域（实时那层），按席位色平涂。 */
  atcAreaFillOpacity: 0.08,
  /**
   * 进近多边形，照 Navigraph 涂得明显：进近只盖一个终端区，涂深了也不会蒙住全图，
   * 而一眼看出哪几个场的进近开着正是这一层要说的。
   */
  atcTraconFillOpacity: 0.28,
  hatch: {
    /** 图块边长（画布像素，必须是 2 的幂才能无缝平铺）。pixelRatio 2。 */
    tile: 16,
    /** 相邻两条斜线的间距（画布像素）。必须整除 `tile`。 */
    spacing: 8,
    lineWidth: 1.5,
    opacity: 0.55,
  },
  /** 禁区的斜线更密一倍。 */
  prohibitedSpacing: 4,
  dangerDash: [4, 3],
  lineOpacity: 0.9,
} as const;

/**
 * 倾斜视角的立体图层：空域块、计划航线的高度剖面、在线机组的高度柱。
 *
 * **三层共用一个放大倍数**（`extrudeHeight`），高低才比得了。真实比例下 FL350 只有
 * 10.7 km，全国视野里压成一张纸，所以按缩放放大：远看放得多，近看接近真实。
 *
 * 这五层只在地图倾斜时显示，开关在 `RouteMap`（`visibility`，不写进样式 —— 写进来的
 * 话 `applyStyle` 切主题时会把它改回去）。
 */
export const EXTRUDE = {
  /** `[缩放, 倍数]`。 */
  exaggeration: [
    [3, 20],
    [6, 8],
    [9, 3],
    [12, 1.5],
  ] as Stops,
  /** 空域上限缺席（`UNLTD`）时画到多高，米。FL600。 */
  unlimitedM: 18288,
  opacity: {
    airspace: 0.3,
    wall: 0.16,
    ribbon: 0.9,
    stalk: 0.45,
    cap: 0.95,
  },
  /** 倾斜多少度起算 3D 视图，立体图层出现。 */
  minPitch: 10,
  /** 「3D」按钮倾斜到多少度。 */
  pitch: 55,
  maxPitch: 70,
} as const;

/** 米数按缩放放大成立体高度。见 `EXTRUDE`。 */
export function extrudeHeight(meters: unknown): unknown {
  const out: unknown[] = ["interpolate", ["linear"], ["zoom"]];
  for (const [zoom, factor] of EXTRUDE.exaggeration) {
    out.push(zoom, ["*", meters, factor]);
  }
  return out;
}

/** 立体图层的 id，`RouteMap` 按倾斜与否整体开关。 */
export const EXTRUSION_LAYERS = [
  "airspace-volume",
  "route-profile-wall",
  "route-profile",
  "traffic-stalks",
  "traffic-caps",
] as const;

// ---------------------------------------------------------------- 图片

/**
 * 按主题分两份注册的图标（`lib/chartIcons.ts` 画）。颜色直接画进图里而不走 SDF 着
 * 色：线条细，SDF 会把抗锯齿的边吃掉一半。
 */
export const THEMED_ICONS = [
  "vor",
  "vordme",
  "dme",
  "tacan",
  "vortac",
  "ndb",
  "navaid",
  "waypoint",
  "apt-major",
  "apt-minor",
] as const;
export type ThemedIcon = (typeof THEMED_ICONS)[number];

/** 航路代号牌，可拉伸（`addImage` 的 `stretchX/stretchY/content`），两套主题各一份。 */
export const SHIELDS = ["shield-rnav", "shield-conv"] as const;
export type Shield = (typeof SHIELDS)[number];

/** 斜线图块，同样两套主题各一份。 */
export const PATTERNS = ["hatch-restricted", "hatch-prohibited"] as const;
export type Pattern = (typeof PATTERNS)[number];

/** 飞机，SDF，靠 `icon-color` 着色（高度色带、自己那架）。不分主题。 */
export const AIRCRAFT_ICON = "aircraft";

/** 自己的航向楔，SDF，窄头朝下，按航向转，`icon-color` 用自己的颜色。不分主题。 */
export const OWN_WEDGE_ICON = "own-wedge";

/**
 * 等待航线上的方向箭头，SDF，朝北画，颜色随所在的段（`icon-color`）。不用字形：本站
 * 只带 Noto Sans 的 0–511 两片，箭头字符不在里面，请求别的片只会 404。
 */
export const HOLD_ARROW_ICON = "hold-arrow";

/** 导航台类别 → 符号。 */
export const NAVAID_ICON: Record<NavaidClass, ThemedIcon> = {
  vor: "vor",
  vordme: "vordme",
  dme: "dme",
  tacan: "tacan",
  vortac: "vortac",
  ndb: "ndb",
  other: "navaid",
};

export function themedImage(
  key: ThemedIcon | Pattern | Shield,
  theme: Theme,
): string {
  return `${key}-${theme}`;
}

/** 样式里可能引用的全部图片名。`chartIcons.ts` 注册的必须正好是这些。 */
export function allImageIds(): string[] {
  const out: string[] = [AIRCRAFT_ICON, HOLD_ARROW_ICON, OWN_WEDGE_ICON];
  for (const theme of ["light", "dark"] as const) {
    for (const key of THEMED_ICONS) out.push(themedImage(key, theme));
    for (const key of PATTERNS) out.push(themedImage(key, theme));
    for (const key of SHIELDS) out.push(themedImage(key, theme));
  }
  return out;
}

// ---------------------------------------------------------------- 表达式

/**
 * 缩放插值。**`["zoom"]` 只能是顶层 interpolate / step 的输入** —— 包进 `case` 或乘
 * 法里，MapLibre 拒绝整条属性、整层不画，而且不报到构建期。
 */
export function ramp(stops: Stops, curve: unknown = ["linear"]): unknown {
  return ["interpolate", curve, ["zoom"], ...stops.flat()];
}

/**
 * 按条件在两组锚点之间选，**`case` 放进每个锚点里**，zoom 留在最外层。两组锚点的
 * 缩放必须一致。
 */
export function rampCase(
  condition: unknown,
  whenTrue: Stops,
  whenFalse: Stops,
): unknown {
  if (
    whenTrue.length !== whenFalse.length ||
    whenTrue.some(([z], i) => z !== whenFalse[i][0])
  ) {
    throw new Error("rampCase: 两组锚点的缩放不一致");
  }
  return [
    "interpolate",
    ["linear"],
    ["zoom"],
    ...whenTrue.flatMap(([z, v], i) => [
      z,
      ["case", condition, v, whenFalse[i][1]],
    ]),
  ];
}

/**
 * 这条航段在计划上：它的 `leg`（`lib/airways.ts` 的 `legKey`）在 `legs` 里。高亮只改
 * 样式里这份清单（`RouteMap` 的 `applyStyle`），航路网的数据不动，不重传。
 */
export function onRouteOf(legs: readonly string[]): unknown[] {
  return ["in", ["get", "leg"], ["literal", [...legs]]];
}

/**
 * 这个航路点在计划上：`key` 在 `fixes`（`planPointsOnChart` 对上的）里，或者是点亮航
 * 段的端点（在 `legs` 的某个 `legKey` 里）。计划航线自己写点名（`route-labels`），这
 * 些点在航路点图层上就不再写一遍。
 */
export function onRouteFixOf(
  legs: readonly string[],
  fixes: readonly string[],
): unknown[] {
  const keys = new Set<string>(fixes);
  for (const leg of legs) {
    const [, a, b] = leg.split("|");
    keys.add(a);
    keys.add(b);
  }
  return ["in", ["get", "key"], ["literal", [...keys]]];
}

/** 计划航线按段取色：`seg` 是 sid / star / approach / route。 */
export function routeSegmentColor(c: ColorRoles): unknown {
  return [
    "match",
    ["get", "seg"],
    "sid",
    c.routeSid,
    "star",
    c.routeStar,
    "approach",
    c.routeApproach,
    "missed",
    c.routeApproach,
    c.route,
  ];
}

/** 等待航线（routeGeometry 的 hold 要素）。 */
const isHold = ["==", ["get", "hold"], 1];
/** 禁区、限制区、危险区从 `ZOOM.specialUse` 起画；别的空域不受限。 */
const specialUseVisible = [
  "any",
  [
    "!",
    [
      "match",
      ["get", "cls"],
      ["restricted", "prohibited", "danger"],
      true,
      false,
    ],
  ],
  [">=", ["zoom"], ZOOM.specialUse],
];
const notLow = ["!=", ["get", "level"], "low"];
/**
 * 航段两端让给定位点的那一截（`airways.ts` 的 `toAirwayLines`）。没有 `part` 的要素算实
 * 线 —— 只有明确标了 `stub` 的才是虚线。
 */
const isStub = ["==", ["get", "part"], "stub"];
const notStub = ["!", isStub];

/** 管制席位色。**不跟主题**：席位色是和 can-radar 共用的身份编码。 */
export function facilityColor(): unknown {
  const cases: (string | number)[] = [];
  for (const [facility, color] of Object.entries(FACILITY_COLORS)) {
    cases.push(Number(facility), color);
  }
  // 兜底：没见过的 facility 画成 OBS 的灰，而不是让整条表达式失效。
  return ["match", ["get", "facility"], ...cases, FACILITY_COLORS[0]];
}

/**
 * 管制标注的字色：写在 `background`（光晕）上的席位色（`lib/atc.ts` 的 `facilityTextHex`），
 * 两套主题下每个标注对光晕都有 4.5:1。和 `facilityColor` 同一个 `match` 形状；点、线、面
 * 照用 `facilityColor`。
 */
export function facilityTextColor(background: string): unknown {
  const cases: (string | number)[] = [];
  for (const facility of Object.keys(FACILITY_COLORS).map(Number)) {
    cases.push(facility, facilityTextHex(facility, background));
  }
  return [
    "match",
    ["get", "facility"],
    ...cases,
    facilityTextHex(0, background),
  ];
}

/**
 * 进近的标注（`kind` 为 `tracon`）落在多边形最北的顶点上，边界线正好从那里过：挂到顶点上方，
 * 线从字下面走，不穿过字。别的标注在点上居中。
 */
const isTraconLabel = ["==", ["get", "kind"], "tracon"];

/** 区域标牌底下那行情报区代号（`lib/atcCoverage.ts` 的 `firName`），单独一层画。 */
const isFirNameLabel = ["==", ["get", "kind"], "firName"];

/**
 * 管制范围的颜色。区域一律用区域那个青色（can-radar 的 `AREA_COLORS.active`），
 * 不按 facility：`controllers` 里偶尔有 facility 7 的区域席位，按席位色会画成
 * ATIS 的琥珀。进近多边形和范围圈按席位色。
 */
export function atcAreaColor(): unknown {
  return [
    "case",
    ["==", ["get", "kind"], "fir"],
    FACILITY_COLORS[6],
    facilityColor(),
  ];
}

const isRangeRing = ["==", ["get", "kind"], "ring"];

/** 在线机组按高度档取色。**跟主题**：viridis 有深浅两条。 */
export function altitudeBandColor(theme: Theme): unknown {
  const ramp = altitudeRamp(theme);
  const cases: (string | number)[] = [];
  ramp.forEach((color, band) => cases.push(band, color));
  return ["match", ["get", "band"], ...cases, ramp[0]];
}

/**
 * 在线机组标注的字色：高度档的颜色往黑或白挪到刚好对光晕 4.5:1（`legibleHex`），本来就
 * 够的不动。图标照用 `altitudeBandColor`。
 */
export function altitudeBandTextColor(theme: Theme, halo: string): unknown {
  const ramp = altitudeRamp(theme).map((color) => legibleHex(color, halo));
  const cases: (string | number)[] = [];
  ramp.forEach((color, band) => cases.push(band, color));
  return ["match", ["get", "band"], ...cases, ramp[0]];
}

function groundFeatureColor(c: ColorRoles): unknown {
  return [
    "match",
    ["get", "kind"],
    "runway",
    c.groundRunway,
    "apron",
    c.groundApron,
    "terminal",
    c.groundApron,
    "parking_position",
    c.groundStand,
    "holding_position",
    c.groundHold,
    c.groundTaxiway,
  ];
}

function groundPointColor(c: ColorRoles): unknown {
  return [
    "match",
    ["get", "kind"],
    "holding_position",
    c.groundHold,
    c.groundStand,
  ];
}

/**
 * 地面线宽：真实米数换成像素（Web Mercator，纬度 35°：z12 约 31 m/px、z18 约
 * 0.49 m/px），下限防止低缩放时整片消失。`fallbackM` 是缺宽度时按多少米算。
 */
function groundWidth(fallbackM: number): unknown {
  const w = ["case", [">", ["get", "widthM"], 0], ["get", "widthM"], fallbackM];
  return [
    "interpolate",
    ["exponential", 2],
    ["zoom"],
    GROUND_MIN_ZOOM,
    ["max", 0.6, ["/", w, 31.3]],
    18,
    ["max", 2, ["/", w, 0.49]],
  ];
}

function airspaceColor(c: ColorRoles): unknown {
  return [
    "match",
    ["get", "cls"],
    "restricted",
    c.restricted,
    "prohibited",
    c.prohibited,
    "danger",
    c.danger,
    "app",
    c.app,
    c.ctr,
  ];
}

function navaidIcon(theme: Theme): unknown {
  const cases: string[] = [];
  for (const [cls, key] of Object.entries(NAVAID_ICON)) {
    if (cls === "other") continue;
    cases.push(cls, themedImage(key, theme));
  }
  return [
    "match",
    ["get", "cls"],
    ...cases,
    themedImage(NAVAID_ICON.other, theme),
  ];
}

const isMajor = ["==", ["get", "major"], 1];
const isRnav = ["==", ["get", "rnav"], 1];

function airportIcon(theme: Theme): unknown {
  return [
    "case",
    isMajor,
    themedImage("apt-major", theme),
    themedImage("apt-minor", theme),
  ];
}

// ---------------------------------------------------------------- 经纬网

/** 经纬网标注：`N35°`、`E120°`，0° 和 180° 不带字母。 */
export function gridLabel(axis: "lat" | "lon", deg: number): string {
  if (deg === 0 || Math.abs(deg) === 180) return `${Math.abs(deg)}°`;
  const hemi = axis === "lat" ? (deg > 0 ? "N" : "S") : deg > 0 ? "E" : "W";
  return `${hemi}${Math.abs(deg)}°`;
}

/**
 * 1° 一条的经纬网，每条带 `step`（它落在的最粗一档：10、5、1）和 `label`。经线按
 * 纬度采样成折线，不依赖当前投影。
 */
export function graticule(): FeatureCollection {
  const features: Feature[] = [];
  const step = (deg: number) => (deg % 10 === 0 ? 10 : deg % 5 === 0 ? 5 : 1);
  for (let lon = -180; lon <= 180; lon += 1) {
    const coords: [number, number][] = [];
    for (let lat = -80; lat <= 80; lat += 5) coords.push([lon, lat]);
    features.push({
      type: "Feature",
      properties: { step: step(lon), label: gridLabel("lon", lon) },
      geometry: { type: "LineString", coordinates: coords },
    });
  }
  for (let lat = -80; lat <= 80; lat += 1) {
    const coords: [number, number][] = [];
    for (let lon = -180; lon <= 180; lon += 5) coords.push([lon, lat]);
    features.push({
      type: "Feature",
      properties: { step: step(lat), label: gridLabel("lat", lat) },
      geometry: { type: "LineString", coordinates: coords },
    });
  }
  return { type: "FeatureCollection", features };
}

// ---------------------------------------------------------------- 图层

/** 图层的宽松形状。合法性交给 MapLibre 的校验器（check:style / 测试）。 */
export interface ChartLayer {
  id: string;
  type:
    | "background"
    | "fill"
    | "line"
    | "symbol"
    | "circle"
    | "fill-extrusion"
    | "raster"
    | "hillshade"
    | "color-relief";
  source?: string;
  "source-layer"?: string;
  minzoom?: number;
  maxzoom?: number;
  filter?: unknown;
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
}

/** 全部 GeoJSON source。`grid` 带数据，其余建成空的，由 `RouteMap` 灌。 */
export const SOURCE_IDS = [
  "land",
  "grid",
  "landDetail",
  "borders",
  "ground",
  "runways",
  "airports",
  "airways",
  "airwayFixes",
  "navaids",
  "airspaces",
  "firs",
  "mora",
  "oceanic",
  "atcAreas",
  "atcLabels",
  "atcTags",
  "atc",
  "route",
  "route3d",
  "markers",
  "traffic",
  "traffic3d",
  "ownTrack",
  "own",
] as const;

/**
 * 标注带一个**看不见的**同款图标：同一层的字会绕开它，更下面的标注也会绕开它（它
 * 先进碰撞索引）。看得见的符号在更低的符号层里画，不参与避让 —— 否则符号在下、标
 * 注在上，MapLibre 先放标注，标注会压在别的符号上。
 */
function labelLayout(
  icon: unknown,
  iconSize: unknown,
  text: Record<string, unknown>,
): Record<string, unknown> {
  return {
    "icon-image": icon,
    "icon-size": iconSize,
    "icon-allow-overlap": true,
    "icon-ignore-placement": false,
    // 字放不下时图标照样占位，下面的标注才不会压到符号上。
    "text-optional": true,
    "text-font": TEXT.font,
    "text-variable-anchor": ["top", "bottom", "right", "left"],
    "text-radial-offset": ICON.labelOffset,
    "text-justify": "auto",
    ...text,
  };
}

/** 看得见的符号：全画，不参与避让（避让由标注层里那份看不见的图标负责）。 */
const symbolOnly = {
  "icon-allow-overlap": true,
  "icon-ignore-placement": true,
};

/** 不随主题变的样式选项。`themedProperties` 同样收它。 */
export interface StyleOptions {
  /** 计划中间的点对上的航路点和导航台（`planPointsOnChart`），名字归 `route-labels`。 */
  planPoints?: PlanPointsOnChart;
  /** 专注航路：计划以外的航路、代号牌和航路点压淡（`OPACITY.focusDim`）。 */
  routeFocus?: boolean;
  /**
   * VFR 地面瓦片的站点 origin 和版本（`lib/vfrGround.ts`）。不给时地址里两个都是空
   * 串：瓦片路由回 400，地图挂失败提示，VFR 其余部分照常。
   */
  vfrTiles?: { origin: string; version: string };
}

/** VFR 地面底图的图层，`RouteMap` 只在 VFR 图上设成可见。 */
export const VFR_LAYER_IDS = [
  "vfr-relief",
  "vfr-hillshade",
  "vfr-landcover",
  "vfr-water",
  "vfr-waterway",
  "vfr-rail",
  "vfr-road",
  "vfr-power",
  "vfr-aeroway",
  "vfr-place",
] as const;

/**
 * 建整份样式。图层顺序自下而上：
 *
 *   底图（海、陆、国界、经纬网）→ 机场地面 → 空域填充 → 空域和情报区边界 → 空域立体块
 *   → 航路 → 大洋航迹 → 计划航线 → 航线高度剖面 → 航路点 / 导航台 / 机场符号 → 全部标注
 *   → 机组高度柱 → 在线机组 → 自己的航迹 → 自己
 *
 * 标注内部自下而上是：经纬网、MORA、情报区、大洋航迹号、空域、地面、航路点、航路代号牌、
 * 导航台、计划航线中间的点名、机场、计划航线的起降机场、跑道号、管制、计划航线的航路代号和
 * 等待航向。MapLibre 先放上面的，所以后者优先。
 */
/**
 * `routeLegs`：计划点亮的航段键，见 `onRouteOf`。`routeAirports`：计划航线上的机场代号
 * （`lib/routeGeometry.ts` 的 `routeAirports`），名字归 `route-endpoint-labels` 写。
 * `options`：见 `StyleOptions`。
 */
export function buildStyle(
  theme: Theme,
  routeLegs: readonly string[] = [],
  routeAirports: readonly string[] = [],
  options: StyleOptions = {},
): StyleSpecification {
  const c = COLORS[theme];
  const onRoute = onRouteOf(routeLegs);
  const onRouteFix = onRouteFixOf(routeLegs, options.planPoints?.fixes ?? []);
  const onRouteNavaid = [
    "in",
    ["get", "key"],
    ["literal", [...(options.planPoints?.navaids ?? [])]],
  ];
  /* 专注时计划以外的线和航路点乘 `focusDim`，标注干脆不放（压淡的字读不出，只剩一
   * 块块淡色牌子，还照样占着避让的位置）。属性和 filter 在两种状态下都写：`applyStyle`
   * 只设列出来的，关掉专注时少写一个就留在专注的值上。 */
  const dimBy = options.routeFocus ? OPACITY.focusDim : 1;
  const dimmed = (stops: Stops): Stops =>
    stops.map(([z, v]) => [z, v * dimBy] as const);
  /** 专注时只留计划上的；平时恒真。 */
  const focusOnly = (onPlan: unknown) => (options.routeFocus ? onPlan : true);
  const halo = { "text-halo-color": c.halo, "text-halo-width": TEXT.haloWidth };
  const routeLabelPaint = {
    "text-color": c.marker,
    "text-halo-color": c.routeCasing,
    "text-halo-width": 1.6,
  };
  const oceanicColor = [
    "match",
    ["get", "system"],
    "PACOTS",
    OCEANIC_COLORS.PACOTS,
    OCEANIC_COLORS.NAT,
  ];
  const img = (key: ThemedIcon | Pattern | Shield) => themedImage(key, theme);
  /** 自己的航向朝南（135°–225°，开区间），航向楔会盖住下方的标注。 */
  const headingSouth = [
    "all",
    [">", ["get", "heading"], 135],
    ["<", ["get", "heading"], 225],
  ];

  const sources: Record<string, unknown> = {};
  for (const id of SOURCE_IDS) {
    sources[id] = {
      type: "geojson",
      data:
        id === "grid"
          ? graticule()
          : { type: "FeatureCollection", features: [] },
    };
  }
  /* 降水瓦片（`lib/weather.ts`）。唯一一个栅格 source：走本站同源反代，`maxzoom` 是
   * can-api 的上限，再往上 MapLibre 放大 z6 那一张。图层默认 `visibility: none`，隐藏
   * 时 MapLibre 不取瓦片。 */
  sources[WEATHER_SOURCE] = {
    type: "raster",
    tiles: [WEATHER_TILE_URL],
    tileSize: 256,
    maxzoom: WEATHER_MAX_ZOOM,
  };
  /* VFR 地面底图。图层默认 `visibility: none`，隐藏时 MapLibre 不取瓦片，所以 HIGH /
   * LOW 一块都不取。 */
  const vfr = options.vfrTiles ?? { origin: "", version: "" };
  /* 瓦片只覆盖这个范围（`scripts/build-vfr-tiles/`），范围外不发请求。 */
  const vfrBounds: [number, number, number, number] = [55, -20, 180, 70];
  sources[VFR_GROUND_SOURCE] = {
    type: "vector",
    tiles: [vfrTileUrl("ground", vfr.version, vfr.origin)],
    bounds: vfrBounds,
    maxzoom: VFR_GROUND_MAX_ZOOM,
  };
  sources[VFR_DEM_SOURCE] = {
    type: "raster-dem",
    tiles: [vfrTileUrl("dem", vfr.version, vfr.origin)],
    bounds: vfrBounds,
    tileSize: 256,
    maxzoom: VFR_DEM_MAX_ZOOM,
    encoding: "terrarium",
  };

  const airportSize = rampCase(isMajor, ICON.airportMajor, ICON.airportMinor);
  const airportVisible = ["any", isMajor, [">=", ["zoom"], ZOOM.airportAll]];
  const navaidVisible = [
    "any",
    ["==", ["get", "tier"], "vor"],
    [">=", ["zoom"], ZOOM.minorNavaids],
  ];
  /* 航路点：低空的等低空航路出来；和导航台重合的（`markNavaidFixes`）在那个台画出
   * 来的缩放上让位。 */
  const fixVisible = [
    "all",
    ["any", notLow, [">=", ["zoom"], ZOOM.airwaysLow]],
    ["!=", ["get", "navaid"], "vor"],
    [
      "!",
      [
        "all",
        ["==", ["get", "navaid"], "minor"],
        [">=", ["zoom"], ZOOM.minorNavaids],
      ],
    ],
  ];
  const gridVisible = [
    "any",
    ["==", ["get", "step"], 10],
    ["all", ["==", ["get", "step"], 5], [">=", ["zoom"], ZOOM.grid5]],
    [">=", ["zoom"], ZOOM.grid1],
  ];

  const layers: ChartLayer[] = [
    // ------------------------------------------------ 底图
    { id: "ocean", type: "background", paint: { "background-color": c.ocean } },
    {
      id: "land",
      type: "fill",
      source: "land",
      paint: { "fill-color": c.land },
    },
    {
      // 50m 海岸线到细节那一级交棒，两条分辨率不同的海岸线叠着会起毛边。
      id: "land-outline",
      type: "line",
      source: "land",
      maxzoom: ZOOM.landDetail,
      paint: { "line-color": c.landLine, "line-width": WIDTH.landOutline },
    },
    {
      id: "land-detail",
      type: "fill",
      source: "landDetail",
      minzoom: ZOOM.landDetail,
      paint: { "fill-color": c.land },
    },
    // ------------------------------------------------ VFR 地面（`lib/vfrGround.ts`）
    // 全部默认隐藏，`RouteMap.applyChart` 在 VFR 图上打开。
    {
      id: "vfr-relief",
      type: "color-relief",
      source: VFR_DEM_SOURCE,
      layout: { visibility: "none" },
      paint: {
        "color-relief-color": [
          "interpolate",
          ["linear"],
          ["elevation"],
          0,
          c.reliefLow,
          600,
          c.reliefMid,
          2000,
          c.reliefHigh,
          5000,
          c.reliefPeak,
        ],
        "color-relief-opacity": 0.6,
      },
    },
    {
      id: "vfr-hillshade",
      type: "hillshade",
      source: VFR_DEM_SOURCE,
      layout: { visibility: "none" },
      paint: {
        "hillshade-shadow-color": c.hillShadow,
        "hillshade-highlight-color": c.hillHighlight,
        "hillshade-exaggeration": 0.35,
      },
    },
    {
      id: "vfr-landcover",
      type: "fill",
      source: VFR_GROUND_SOURCE,
      "source-layer": "landcover",
      layout: { visibility: "none" },
      paint: {
        "fill-color": [
          "match",
          ["get", "kind"],
          "forest",
          c.vfrForest,
          c.vfrUrban,
        ],
      },
    },
    {
      id: "vfr-water",
      type: "fill",
      source: VFR_GROUND_SOURCE,
      "source-layer": "water",
      layout: { visibility: "none" },
      paint: { "fill-color": c.ocean },
    },
    {
      id: "vfr-waterway",
      type: "line",
      source: VFR_GROUND_SOURCE,
      "source-layer": "waterway",
      layout: { visibility: "none" },
      paint: {
        "line-color": c.vfrWaterLine,
        "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.5, 11, 1.5],
      },
    },
    {
      id: "vfr-rail",
      type: "line",
      source: VFR_GROUND_SOURCE,
      "source-layer": "rail",
      layout: { visibility: "none" },
      paint: {
        "line-color": c.vfrRail,
        "line-width": 1,
        "line-dasharray": [4, 2],
      },
    },
    {
      id: "vfr-road",
      type: "line",
      source: VFR_GROUND_SOURCE,
      "source-layer": "road",
      layout: { visibility: "none", "line-cap": "round" },
      paint: {
        "line-color": [
          "match",
          ["get", "kind"],
          ["motorway", "trunk"],
          c.vfrRoadMajor,
          c.vfrRoad,
        ],
        "line-width": ["interpolate", ["linear"], ["zoom"], 5, 0.5, 11, 2],
      },
    },
    {
      id: "vfr-power",
      type: "line",
      source: VFR_GROUND_SOURCE,
      "source-layer": "power",
      layout: { visibility: "none" },
      paint: {
        "line-color": c.vfrPower,
        "line-width": 0.8,
        "line-dasharray": [6, 3],
      },
    },
    {
      id: "vfr-aeroway",
      type: "fill",
      source: VFR_GROUND_SOURCE,
      "source-layer": "aeroway",
      layout: { visibility: "none" },
      paint: { "fill-color": c.vfrAeroway },
    },
    {
      // 地名在一切航图标注之下：MapLibre 先放上面的层，所以导航台、机场先占位。
      id: "vfr-place",
      type: "symbol",
      source: VFR_GROUND_SOURCE,
      "source-layer": "place",
      layout: {
        visibility: "none",
        "text-field": ["coalesce", ["get", "name"], ["get", "name_en"]],
        "text-font": TEXT.font,
        "text-size": ["match", ["get", "kind"], "city", 13, 11],
      },
      paint: {
        "text-color": c.vfrPlace,
        "text-halo-color": c.halo,
        "text-halo-width": 1.2,
      },
    },
    {
      id: "land-detail-outline",
      type: "line",
      source: "landDetail",
      minzoom: ZOOM.landDetail,
      paint: {
        "line-color": c.landLine,
        "line-width": WIDTH.landDetailOutline,
      },
    },
    {
      // 国界虚线：它常和海岸线、情报区边界挨着走，三条实线并排谁也读不出。
      id: "borders",
      type: "line",
      source: "borders",
      minzoom: ZOOM.borders,
      paint: {
        "line-color": c.border,
        "line-width": WIDTH.border,
        "line-dasharray": [3, 2],
      },
    },
    {
      id: "grid",
      type: "line",
      source: "grid",
      filter: gridVisible,
      paint: { "line-color": c.grid, "line-width": WIDTH.grid },
    },

    // ------------------------------------------------ 降水
    {
      // 底图之上、其余一切之下。开关在 `RouteMap`（`visibility`）。低缩放看大片雨区，
      // 浓一些；放大后底下细节多，淡一些。
      id: WEATHER_SOURCE,
      type: "raster",
      source: WEATHER_SOURCE,
      layout: { visibility: "none" },
      paint: {
        "raster-opacity": [
          "interpolate",
          ["linear"],
          ["zoom"],
          3,
          0.8,
          10,
          0.6,
        ],
        "raster-fade-duration": 300,
        "raster-resampling": "linear",
      },
    },

    // ------------------------------------------------ 机场地面
    {
      // 自下而上：道肩、航站楼与机坪、停机位、滑行道、跑道、跑道标志。被挡住损失越大的越靠上。
      id: "ground-shoulders",
      type: "fill",
      source: "ground",
      minzoom: ZOOM.ground + 1,
      filter: [
        "all",
        ["==", ["geometry-type"], "Polygon"],
        ["==", ["get", "kind"], "shoulder"],
      ],
      paint: { "fill-color": c.groundApron, "fill-opacity": 0.9 },
    },
    {
      id: "ground-terminals",
      type: "line",
      source: "ground",
      minzoom: ZOOM.ground + 1,
      filter: ["match", ["get", "kind"], ["terminal", "apron"], true, false],
      paint: {
        "line-color": groundFeatureColor(c),
        "line-width": groundWidth(30),
        "line-opacity": 0.9,
      },
    },
    {
      id: "ground-stands",
      type: "line",
      source: "ground",
      minzoom: ZOOM.ground + 1,
      filter: ["==", ["get", "kind"], "parking_position"],
      paint: {
        "line-color": groundFeatureColor(c),
        "line-width": groundWidth(12),
        "line-opacity": 0.9,
      },
    },
    {
      id: "ground-taxiways",
      type: "line",
      source: "ground",
      minzoom: ZOOM.ground + 1,
      filter: [
        "match",
        ["get", "kind"],
        ["taxiway", "holding_position"],
        true,
        false,
      ],
      paint: {
        "line-color": groundFeatureColor(c),
        "line-width": groundWidth(23),
        "line-opacity": 0.9,
      },
    },
    {
      /* 跑道，来自 can-db 的 `/aip/runways`（整库一份，34 kB）。从这一级起接替机场
       * 符号里那根跑道杠。z12 之前按像素给宽度，之后按真实米数。 */
      id: "runways",
      type: "line",
      source: "runways",
      minzoom: ZOOM.runwayLines,
      filter: ["==", ["get", "kind"], "runway"],
      paint: {
        "line-color": c.groundRunway,
        "line-width": ramp(
          [
            [9, 1.4],
            [12, 4],
            [18, 90],
          ],
          ["exponential", 2],
        ),
        "line-opacity": 0.95,
      },
    },
    {
      // 跑道标志，和机位号同一级才出。
      id: "ground-runway-markings",
      type: "fill",
      source: "ground",
      minzoom: ZOOM.ground + 4,
      filter: [
        "all",
        ["==", ["geometry-type"], "Polygon"],
        ["==", ["get", "kind"], "runway_marking"],
      ],
      paint: { "fill-color": c.groundMarking },
    },
    {
      // 单点要素：等待位置和一部分机位本来就是一个点。滑行道代号点只出字，见 ground-labels-way-point。
      id: "ground-points",
      type: "circle",
      source: "ground",
      minzoom: ZOOM.ground + 2,
      filter: [
        "all",
        ["==", ["geometry-type"], "Point"],
        ["!=", ["get", "kind"], "taxiway_label"],
      ],
      paint: {
        "circle-radius": ramp([
          [13, 1.5],
          [17, 4],
        ]),
        "circle-color": groundPointColor(c),
        "circle-opacity": 0.9,
      },
    },

    // ------------------------------------------------ 空域填充
    {
      // 有人上席的空域。很淡：区域席位覆盖整个情报区，填深了全图蒙一层。
      id: "atc-area-fill",
      type: "fill",
      source: "atcAreas",
      // 范围圈不填：它是"大概在这一带"，填上就成了一块像是真有边界的空域。
      filter: ["!", isRangeRing],
      paint: {
        "fill-color": atcAreaColor(),
        "fill-opacity": [
          "match",
          ["get", "kind"],
          "tracon",
          AIRSPACE.atcTraconFillOpacity,
          AIRSPACE.atcAreaFillOpacity,
        ],
      },
    },
    {
      id: "airspace-fill",
      type: "fill",
      source: "airspaces",
      filter: [
        "all",
        ["match", ["get", "cls"], ["restricted", "prohibited"], false, true],
        specialUseVisible,
      ],
      paint: {
        "fill-color": airspaceColor(c),
        "fill-opacity": [
          "match",
          ["get", "cls"],
          "ctr",
          AIRSPACE.fillOpacity.ctr,
          "app",
          AIRSPACE.fillOpacity.app,
          "danger",
          AIRSPACE.fillOpacity.danger,
          AIRSPACE.fillOpacity.other,
        ],
      },
    },
    {
      // 限制区和禁区：斜线填充。图块按主题各画一份（`chartIcons.ts`）。
      id: "airspace-hatch",
      type: "fill",
      // 以下只画边线（`airspace-line`），见 `ZOOM.specialUseHatch`。
      minzoom: ZOOM.specialUseHatch,
      source: "airspaces",
      filter: [
        "all",
        ["match", ["get", "cls"], ["restricted", "prohibited"], true, false],
        specialUseVisible,
      ],
      paint: {
        "fill-pattern": [
          "match",
          ["get", "cls"],
          "prohibited",
          img("hatch-prohibited"),
          img("hatch-restricted"),
        ],
        "fill-opacity": AIRSPACE.hatch.opacity,
      },
    },

    // ------------------------------------------------ 边界
    {
      // 情报区边界：绿色虚线。
      id: "fir-line",
      type: "line",
      source: "firs",
      filter: ["!", ["has", "labelEdge"]],
      paint: {
        "line-color": c.fir,
        "line-width": WIDTH.fir,
        "line-dasharray": [4, 2.5],
        "line-opacity": 0.9,
      },
    },
    {
      id: "airspace-line",
      type: "line",
      source: "airspaces",
      filter: ["all", ["!=", ["get", "cls"], "danger"], specialUseVisible],
      paint: {
        "line-color": airspaceColor(c),
        "line-width": [
          "match",
          ["get", "cls"],
          ["restricted", "prohibited"],
          WIDTH.sua,
          WIDTH.ctr,
        ],
        "line-opacity": AIRSPACE.lineOpacity,
      },
    },
    {
      // 危险区：虚线边。
      id: "airspace-line-danger",
      type: "line",
      source: "airspaces",
      minzoom: ZOOM.specialUse,
      filter: ["==", ["get", "cls"], "danger"],
      paint: {
        "line-color": c.danger,
        "line-width": WIDTH.sua,
        "line-dasharray": AIRSPACE.dangerDash,
        "line-opacity": AIRSPACE.lineOpacity,
      },
    },
    {
      // 有人上席的空域边界。比情报区那条虚线粗、实线。
      id: "atc-area-line",
      type: "line",
      source: "atcAreas",
      filter: ["!", isRangeRing],
      paint: {
        "line-color": atcAreaColor(),
        "line-width": WIDTH.atcArea,
        "line-opacity": 0.9,
      },
    },
    {
      // 进近的范围圈：细、虚、淡，一眼看得出不是真边界。
      id: "atc-range-line",
      type: "line",
      source: "atcAreas",
      filter: isRangeRing,
      paint: {
        "line-color": facilityColor(),
        "line-width": WIDTH.atcRange,
        "line-opacity": 0.3,
        "line-dasharray": [4, 6],
      },
    },
    {
      /* 空域立体块：下限到上限，按类别取色。倾斜时才开（见 EXTRUDE）。下限为 0 是地面，
       * 上限为 0 是不封顶（`verticalLabel` 的 GND / UNLTD）。 */
      id: "airspace-volume",
      type: "fill-extrusion",
      source: "airspaces",
      filter: specialUseVisible,
      paint: {
        "fill-extrusion-color": airspaceColor(c),
        "fill-extrusion-base": extrudeHeight(["get", "lowerM"]),
        "fill-extrusion-height": extrudeHeight([
          "case",
          [">", ["get", "upperM"], 0],
          ["get", "upperM"],
          EXTRUDE.unlimitedM,
        ]),
        "fill-extrusion-opacity": EXTRUDE.opacity.airspace,
      },
    },

    // ------------------------------------------------ 航路
    {
      id: "airways-low",
      type: "line",
      source: "airways",
      minzoom: ZOOM.airwaysLow,
      filter: ["all", ["==", ["get", "level"], "low"], ["!", onRoute], notStub],
      paint: {
        "line-color": c.airwayLow,
        "line-width": ramp(WIDTH.airwayLow),
        "line-opacity": ramp(dimmed(OPACITY.airwayLow)),
      },
    },
    {
      /* 航段两端让给定位点的 1 NM：细、淡的虚线，把实线接进点里，点的符号和点名落在
       * 空白里。和实线同一套分层门槛；计划走过的那几截归 `airways` 画实线。 */
      id: "airway-stubs",
      type: "line",
      source: "airways",
      minzoom: Math.min(ZOOM.airwaysHigh, ZOOM.airwaysLow),
      filter: [
        "all",
        isStub,
        ["!", onRoute],
        [
          "any",
          ["all", notLow, [">=", ["zoom"], ZOOM.airwaysHigh]],
          [">=", ["zoom"], ZOOM.airwaysLow],
        ],
      ],
      layout: { "line-cap": "butt" },
      paint: {
        "line-color": [
          "case",
          ["==", ["get", "level"], "low"],
          c.airwayLow,
          c.airwayHigh,
        ],
        "line-width": ramp(WIDTH.airwayStub),
        "line-opacity": ramp(dimmed(OPACITY.airwayStub)),
        // 单位是线宽：约 2 像素实、2 像素空。
        "line-dasharray": [2.5, 2.5],
      },
    },
    {
      /* 高空和两层都有的航段，加上**计划走过的**任何航段（低空的也在这里）：计划航
       * 线从 `airwaysHigh` 起把这些腿交给航路网点亮，低空那层要到 `airwaysLow` 才
       * 出现，不收进来中间两级就没人画。 */
      id: "airways",
      type: "line",
      source: "airways",
      minzoom: ZOOM.airwaysHigh,
      // 计划走过的航段连两端那截一起画实线：计划航线在定位点上不断开。
      filter: ["all", ["any", notLow, onRoute], ["any", notStub, onRoute]],
      paint: {
        "line-color": [
          "case",
          onRoute,
          c.route,
          ["==", ["get", "level"], "low"],
          c.airwayLow,
          c.airwayHigh,
        ],
        "line-width": rampCase(onRoute, WIDTH.airwayOnRoute, WIDTH.airwayHigh),
        "line-opacity": rampCase(
          onRoute,
          OPACITY.airwayOnRoute,
          dimmed(OPACITY.airwayHigh),
        ),
      },
    },
    {
      /* 大洋航迹：NAT 青、PACOTS 橙，深浅主题同色（和 can-radar 一致）。几何原样画，
       * MultiLineString 断开的地方不连 —— 见 `lib/oceanic.ts`。不设缩放门槛：一条航
       * 迹横跨一个大洋，缩到最小正好看全。 */
      id: "oceanic-tracks",
      type: "line",
      source: "oceanic",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": oceanicColor,
        "line-width": ramp(WIDTH.oceanic),
        "line-opacity": 0.9,
      },
    },

    // ------------------------------------------------ 计划航线
    {
      /* 衬线。在航路网接手那一级，已在航路网上点亮的腿让位（透明，不是 filter ——
       * filter 判不了缩放，而把要素拿掉会让缩小时出洞）。 */
      id: "route-casing",
      type: "line",
      source: "route",
      // 复飞段是虚线，衬线会把间隙填成一条实线。
      filter: ["!=", ["get", "seg"], "missed"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": c.routeCasing,
        "line-width": rampCase(isHold, WIDTH.holdCasing, WIDTH.routeCasing),
        "line-opacity": [
          "step",
          ["zoom"],
          0.9,
          ZOOM.airwaysHigh,
          ["case", ["==", ["get", "onAirway"], 1], 0, 0.9],
        ],
      },
    },
    {
      // 按段分色（`seg`，见 routeGeometry 的 legSegment）。颜色已经区分了程序段和航
      // 路段，不再用虚线。
      id: "route",
      type: "line",
      source: "route",
      filter: ["!=", ["get", "seg"], "missed"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": routeSegmentColor(c),
        "line-width": rampCase(isHold, WIDTH.routeMissed, WIDTH.route),
        "line-opacity": [
          "step",
          ["zoom"],
          1,
          ZOOM.airwaysHigh,
          ["case", ["==", ["get", "onAirway"], 1], 0, 1],
        ],
      },
    },
    {
      // 复飞段：进近色、虚线、细一号。`line-dasharray` 不能按要素取值，所以单开一层。
      id: "route-missed",
      type: "line",
      source: "route",
      filter: ["==", ["get", "seg"], "missed"],
      layout: { "line-cap": "butt", "line-join": "round" },
      paint: {
        "line-color": c.routeApproach,
        "line-width": ramp(WIDTH.routeMissed),
        "line-dasharray": [2, 1.5],
      },
    },
    {
      /* 计划航线的估算高度剖面（`lib/extrude.ts` 的 `routeProfile`）：从地面立起的
       * 半透明幕，和剖面那条带。 */
      id: "route-profile-wall",
      type: "fill-extrusion",
      source: "route3d",
      filter: ["==", ["get", "part"], "wall"],
      paint: {
        "fill-extrusion-color": c.route,
        "fill-extrusion-base": 0,
        "fill-extrusion-height": extrudeHeight(["get", "topM"]),
        "fill-extrusion-opacity": EXTRUDE.opacity.wall,
      },
    },
    {
      id: "route-profile",
      type: "fill-extrusion",
      source: "route3d",
      filter: ["==", ["get", "part"], "ribbon"],
      paint: {
        "fill-extrusion-color": c.route,
        "fill-extrusion-base": extrudeHeight(["get", "baseM"]),
        "fill-extrusion-height": extrudeHeight(["get", "topM"]),
        "fill-extrusion-opacity": EXTRUDE.opacity.ribbon,
      },
    },
    {
      /* 等待航线上的方向箭头，两条边各一支（`holds.ts` 的 `holdMarks`）。压在线
       * 上，全画、不参与避让 —— 和航线是一体的。复飞段的等待同样取进近色。 */
      id: "hold-arrows",
      type: "symbol",
      source: "route",
      minzoom: ZOOM.holdArrows,
      filter: ["==", ["get", "holdMark"], "arrow"],
      layout: {
        "icon-image": HOLD_ARROW_ICON,
        "icon-size": ramp(ICON.holdArrow),
        "icon-rotate": ["get", "rotate"],
        "icon-rotation-alignment": "map",
        ...symbolOnly,
      },
      paint: {
        "icon-color": routeSegmentColor(c),
        "icon-halo-color": c.routeCasing,
        // 细描边，和线的衬线同色：深色底上箭头的边才读得出来。
        "icon-halo-width": 0.8,
      },
    },

    // ------------------------------------------------ 符号
    {
      id: "waypoint-symbols",
      type: "symbol",
      source: "airwayFixes",
      minzoom: ZOOM.waypoints,
      filter: fixVisible,
      layout: {
        "icon-image": img("waypoint"),
        "icon-size": ICON.waypoint,
        ...symbolOnly,
      },
      paint: { "icon-opacity": ["case", onRouteFix, 1, dimBy] },
    },
    {
      id: "navaid-symbols",
      type: "symbol",
      source: "navaids",
      minzoom: ZOOM.vor,
      filter: navaidVisible,
      layout: {
        "icon-image": navaidIcon(theme),
        "icon-size": ICON.navaid,
        ...symbolOnly,
      },
    },
    {
      /* 机场：蓝色小圆，主要机场实心、其余空心。跑道线出现之后有跑道数据的机场不再
       * 画符号，只留标注；没有跑道数据的一直画。 */
      id: "airport-symbols",
      type: "symbol",
      source: "airports",
      minzoom: ZOOM.airportMajor,
      filter: [
        "all",
        airportVisible,
        [
          "any",
          ["<", ["zoom"], ZOOM.runwayLines],
          ["==", ["get", "hasRwy"], 0],
        ],
      ],
      layout: {
        "icon-image": airportIcon(theme),
        "icon-size": airportSize,
        "symbol-sort-key": ["case", isMajor, 0, 1],
        ...symbolOnly,
      },
    },
    {
      // 在线管制席位里没并进机场标牌、也没对上任何范围的（多半是没有进近多边形的进近）。
      id: "atc",
      type: "circle",
      source: "atc",
      paint: {
        "circle-radius": 4,
        "circle-color": facilityColor(),
        "circle-stroke-width": 1,
        "circle-stroke-color": c.halo,
      },
    },
    {
      // 计划航线上的点，和面板推来的其它点。
      id: "markers",
      type: "circle",
      source: "markers",
      paint: {
        "circle-color": c.marker,
        "circle-radius": ["case", ["==", ["get", "airport"], 1], 4, 2.5],
        "circle-stroke-color": c.marker,
        "circle-stroke-width": 0.8,
        "circle-opacity": ["case", ["==", ["get", "airport"], 1], 1, 0.45],
      },
    },

    // ------------------------------------------------ 标注（越往下优先级越高）
    {
      // 经纬网度数，沿线重复。优先级最低。
      id: "grid-labels",
      type: "symbol",
      source: "grid",
      filter: gridVisible,
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 480,
        "text-field": ["get", "label"],
        "text-font": TEXT.font,
        "text-size": TEXT.grid,
        "text-max-angle": 30,
      },
      paint: { "text-color": c.gridLabel, ...halo },
    },
    {
      // Grid MORA：千位大、百位小（`format` 的分段 `font-scale`）。
      id: "mora-labels",
      type: "symbol",
      source: "mora",
      minzoom: ZOOM.mora,
      layout: {
        "text-field": [
          "format",
          ["get", "thousands"],
          {},
          ["get", "hundreds"],
          { "font-scale": 0.68 },
        ],
        "text-font": TEXT.font,
        "text-size": TEXT.mora,
      },
      paint: { "text-color": c.mora, ...halo },
    },
    {
      // 「代号 名字」（`RKRR INCHEON`）沿边界线写在自己那一侧，文字由 `lib/firs.ts`
      // 的 `firLabelEdges` 拼好。
      id: "fir-labels",
      type: "symbol",
      source: "firs",
      minzoom: ZOOM.firLabels,
      filter: ["has", "labelEdge"],
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 400,
        "text-keep-upright": false,
        "text-max-angle": 30,
        // 两侧各一个区的段是一个两行标注（`inside: both`），骑在线上，不偏移。
        "text-offset": [
          "match",
          ["get", "inside"],
          "left",
          ["literal", [0, -0.9]],
          "right",
          ["literal", [0, 0.9]],
          ["literal", [0, 0]],
        ],
        "text-line-height": 1.9,
        "text-field": ["get", "label"],
        "text-font": TEXT.font,
        "text-size": TEXT.fir,
        "text-letter-spacing": 0.12,
      },
      paint: { "text-color": c.fir, ...halo },
    },
    {
      // 航迹号沿线写，颜色跟线。
      id: "oceanic-labels",
      type: "symbol",
      source: "oceanic",
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 300,
        "text-field": ["get", "trackId"],
        "text-font": TEXT.font,
        "text-size": TEXT.oceanic,
        "text-keep-upright": true,
        "text-max-angle": 30,
      },
      paint: { "text-color": oceanicColor, ...halo },
    },
    {
      // 空域代号 + 垂直范围，落在多边形中心。
      id: "airspace-labels",
      type: "symbol",
      source: "airspaces",
      minzoom: ZOOM.airspaceLabels,
      layout: {
        "text-field": ["concat", ["get", "code"], "\n", ["get", "vertical"]],
        "text-font": TEXT.font,
        "text-size": TEXT.airspace,
        "text-line-height": 1.1,
      },
      paint: { "text-color": airspaceColor(c), ...halo },
    },
    {
      // 机位号和等待位置代号，z15 才出。
      id: "ground-labels-spot",
      type: "symbol",
      source: "ground",
      minzoom: ZOOM.ground + 4,
      filter: [
        "all",
        ["has", "name"],
        ["!=", ["get", "name"], ""],
        [
          "match",
          ["get", "kind"],
          ["parking_position", "holding_position"],
          true,
          false,
        ],
      ],
      layout: {
        "text-field": ["get", "name"],
        "text-font": TEXT.font,
        "text-size": TEXT.groundSpot,
      },
      paint: { "text-color": c.groundStand, ...halo },
    },
    {
      // 滑行道代号贴着线走。
      id: "ground-labels-way",
      type: "symbol",
      source: "ground",
      minzoom: ZOOM.ground + 2,
      filter: [
        "all",
        ["has", "name"],
        ["!=", ["get", "name"], ""],
        ["match", ["get", "kind"], ["taxiway"], true, false],
      ],
      layout: {
        "symbol-placement": "line",
        "text-field": ["get", "name"],
        "text-font": TEXT.font,
        "text-size": TEXT.groundWay,
        "text-letter-spacing": 0.05,
        "symbol-spacing": 220,
      },
      paint: { "text-color": c.textMuted, ...halo },
    },
    {
      // 挂不上滑行道线的代号：can-db 给一个点，按点放。字样同 ground-labels-way。
      id: "ground-labels-way-point",
      type: "symbol",
      source: "ground",
      minzoom: ZOOM.ground + 2,
      filter: [
        "all",
        ["==", ["geometry-type"], "Point"],
        ["!=", ["get", "name"], ""],
        ["==", ["get", "kind"], "taxiway_label"],
      ],
      layout: {
        "text-field": ["get", "name"],
        "text-font": TEXT.font,
        "text-size": TEXT.groundWay,
        "text-letter-spacing": 0.05,
      },
      paint: { "text-color": c.textMuted, ...halo },
    },
    {
      // 机坪和航站楼的名字：地标，和滑行道代号同时出现。
      id: "ground-labels-area",
      type: "symbol",
      source: "ground",
      minzoom: ZOOM.ground + 2,
      filter: [
        "all",
        ["has", "name"],
        ["!=", ["get", "name"], ""],
        ["match", ["get", "kind"], ["apron", "terminal"], true, false],
      ],
      layout: {
        "text-field": ["get", "name"],
        "text-font": TEXT.font,
        "text-size": TEXT.groundArea,
        "text-letter-spacing": 0.08,
        "text-transform": "uppercase",
      },
      paint: { "text-color": c.textMuted, ...halo },
    },
    {
      id: "waypoint-labels",
      type: "symbol",
      source: "airwayFixes",
      minzoom: ZOOM.waypointLabels,
      // 计划上的点名归 `route-labels`；专注时其余的也不写。
      filter: ["all", fixVisible, ["!", onRouteFix], focusOnly(false)],
      layout: labelLayout(img("waypoint"), ICON.waypoint, {
        "text-field": ["get", "ident"],
        "text-size": TEXT.waypoint,
      }),
      paint: { "icon-opacity": 0, "text-color": c.waypoint, ...halo },
    },
    {
      /* 航路代号牌：每段一个，放在段中间（`line-center`），顺着线、保持正向；段比牌
       * 短就不放。圆角牌随字拉伸，RNAV 蓝底、常规深底（`isRnavDesignator`）。高空的
       * 先放。 */
      id: "airway-labels",
      type: "symbol",
      source: "airways",
      minzoom: ZOOM.airwayLabels,
      filter: [
        "all",
        notStub,
        ["any", notLow, onRoute, [">=", ["zoom"], ZOOM.airwaysLow]],
        focusOnly(onRoute),
      ],
      layout: {
        "symbol-placement": "line-center",
        "icon-image": ["case", isRnav, img("shield-rnav"), img("shield-conv")],
        "icon-text-fit": "both",
        "icon-text-fit-padding": SHIELD.padding,
        "icon-rotation-alignment": "map",
        "text-field": ["get", "airway"],
        "text-font": TEXT.font,
        "text-size": TEXT.airway,
        "text-letter-spacing": 0.03,
        "text-rotation-alignment": "map",
        "text-keep-upright": true,
        "text-max-angle": 30,
        "symbol-sort-key": ["case", notLow, 0, 1],
      },
      paint: {
        "text-color": ["case", isRnav, c.shieldRnavText, c.shieldConvText],
      },
    },
    {
      id: "navaid-labels",
      type: "symbol",
      source: "navaids",
      minzoom: ZOOM.vorLabels,
      filter: [
        "any",
        ["==", ["get", "tier"], "vor"],
        [">=", ["zoom"], ZOOM.minorNavaidLabels],
      ],
      layout: labelLayout(navaidIcon(theme), ICON.navaid, {
        /* 缩小时只写识别码，放大换成「台名 D 频率 识别码」。计划经过的台，识别码由
         * `route-labels` 写，这里只占符号的位置。 */
        "text-field": [
          "step",
          ["zoom"],
          ["case", onRouteNavaid, "", ["get", "ident"]],
          ZOOM.navaidFullLabels,
          ["get", "label"],
        ],
        "text-size": TEXT.navaid,
        "symbol-sort-key": [
          "case",
          onRouteNavaid,
          -1,
          ["==", ["get", "tier"], "vor"],
          0,
          1,
        ],
      }),
      paint: {
        "icon-opacity": 0,
        "text-color": ["case", ["==", ["get", "cls"], "ndb"], c.ndb, c.navaid],
        ...halo,
      },
    },
    {
      /* 计划航线中间的点名。在航路点、航路代号牌、导航台之上，机场和管制之下，四个方位
       * 里找空位。航图上同一个点让出名字（`waypoint-labels` 的 filter、`navaid-labels`
       * 的空串），不写两遍。计划经过的导航台换成「台名 D 频率 识别码」之后归
       * `navaid-labels` 写，这里不写。 */
      id: "route-labels",
      type: "symbol",
      source: "markers",
      filter: [
        "all",
        ["==", ["get", "onRoute"], 1],
        ["==", ["get", "airport"], 0],
        [
          "any",
          ["<", ["zoom"], ZOOM.navaidFullLabels],
          [
            "!",
            [
              "in",
              ["get", "key"],
              ["literal", [...(options.planPoints?.navaidPoints ?? [])]],
            ],
          ],
        ],
      ],
      layout: {
        "text-field": ["get", "ident"],
        "text-font": TEXT.font,
        "text-size": TEXT.route,
        "text-variable-anchor": ["top", "bottom", "right", "left"],
        "text-radial-offset": 0.8,
        "text-justify": "auto",
      },
      paint: routeLabelPaint,
    },

    {
      id: "airport-labels",
      type: "symbol",
      source: "airports",
      minzoom: ZOOM.airportMajorLabels,
      filter: ["any", isMajor, [">=", ["zoom"], ZOOM.airportAllLabels]],
      layout: labelLayout(airportIcon(theme), airportSize, {
        // 计划航线的起降机场由 `route-endpoint-labels` 写，这里只占符号的位置。
        "text-field": [
          "case",
          ["in", ["get", "icao"], ["literal", [...routeAirports]]],
          "",
          ["get", "icao"],
        ],
        "text-size": rampCase(isMajor, TEXT.airportMajor, TEXT.airportMinor),
        "text-letter-spacing": 0.05,
        "symbol-sort-key": ["case", isMajor, 0, 1],
      }),
      paint: { "icon-opacity": 0, "text-color": c.airport, ...halo },
    },
    {
      /* 计划航线的起降机场。在机场标注之上、管制之下：躲开管制的字，四个方位里找空位，
       * 计划的两头总写得出来。`airport-labels` 不再写这几个机场（`routeAirports`），
       * 名字不写两遍。 */
      id: "route-endpoint-labels",
      type: "symbol",
      source: "markers",
      filter: [
        "all",
        ["==", ["get", "onRoute"], 1],
        ["==", ["get", "airport"], 1],
      ],
      layout: {
        "text-field": ["get", "ident"],
        "text-font": TEXT.font,
        "text-size": TEXT.route,
        "text-variable-anchor": ["top", "bottom", "right", "left"],
        "text-radial-offset": 0.8,
        "text-justify": "auto",
      },
      paint: routeLabelPaint,
    },
    {
      // 跑道号，写在跑道两头的入口上。
      id: "ground-labels-runway",
      type: "symbol",
      source: "runways",
      minzoom: ZOOM.runwayLabels,
      filter: ["==", ["get", "kind"], "runway_end"],
      layout: {
        "text-field": ["get", "ident"],
        "text-font": TEXT.font,
        "text-size": TEXT.runway,
        "text-letter-spacing": 0.1,
      },
      paint: { "text-color": c.groundRunway, ...halo },
    },
    {
      /* 区域标牌底下那行情报区代号：大号绿字，挂在标牌下面。和标牌同一个点（见
         `lib/atcCoverage.ts`），优先级比标牌低，挤的时候先让。 */
      id: "atc-fir-names",
      type: "symbol",
      source: "atcLabels",
      minzoom: ZOOM.atcAreaLabels,
      filter: isFirNameLabel,
      layout: {
        "text-field": ["get", "label"],
        "text-font": TEXT.font,
        "text-size": ATC_LABEL.firNameSize,
        "text-letter-spacing": 0.15,
        "text-anchor": "top",
        // 和标牌的框隔开：贴得太紧时两者的碰撞框相交，整行被避让掉。
        "text-offset": [0, 1],
      },
      paint: { "text-color": ATC_LABEL.firName, ...halo },
    },
    {
      /* 有人上席的空域，一块一个深蓝底白字的标牌：区域写扇区名，标在边界外接框中心；
         进近写「扇区 APP」，标在多边形最北的顶点（can-radar 的标牌位置，
         `lib/atcCoverage.ts`），挂在顶点上方（`isTraconLabel`），框的下沿也不压线。 */
      id: "atc-area-labels",
      type: "symbol",
      source: "atcLabels",
      minzoom: ZOOM.atcAreaLabels,
      filter: ["!", isFirNameLabel],
      layout: {
        "icon-image": atcBoxImage(theme),
        "icon-text-fit": "both",
        "icon-text-fit-padding": ATC_LABEL.padding,
        "text-field": ["get", "label"],
        "text-font": TEXT.font,
        "text-size": TEXT.atc,
        "text-letter-spacing": 0.08,
        "text-anchor": ["case", isTraconLabel, "bottom", "center"],
        "text-offset": [
          "case",
          isTraconLabel,
          ["literal", [0, -0.7]],
          ["literal", [0, 0]],
        ],
      },
      paint: { "text-color": ATC_LABEL.text },
    },
    {
      // 没进标牌也没对上范围的席位，写呼号。频率在详情卡里。
      id: "atc-labels",
      type: "symbol",
      source: "atc",
      layout: {
        "text-field": ["get", "callsign"],
        "text-font": TEXT.font,
        "text-size": TEXT.atc,
        "text-offset": [0, 1.1],
        "text-anchor": "top",
      },
      paint: { "text-color": facilityTextColor(c.halo), ...halo },
    },
    {
      /* 机场标牌（`lib/atcTags.ts`）：一个场一张，四格 D G T A。图片名按机场、四格和
         主题拼（`tagImageExpression`），`atcTagImage.ts` 缺图时现画；切主题时这条属性
         跟着换，新主题那一套随之现画。挂在机场上方，机场符号不被盖住。全画（两个场
         挨得近时宁可叠着也不丢一个），但占位，下面的标注绕开它。 */
      id: "atc-tags",
      type: "symbol",
      source: "atcTags",
      layout: {
        "icon-image": tagImageExpression(theme),
        "icon-anchor": "bottom",
        "icon-offset": [0, -6],
        "icon-allow-overlap": true,
        "icon-ignore-placement": false,
      },
    },
    {
      /* 计划航线的沿线航路代号。在航路代号出现那一级，已在航路网上点亮的腿把标注交
       * 给 `airway-labels`。 */
      id: "route-airways",
      type: "symbol",
      source: "route",
      minzoom: ZOOM.routeAirwayLabels,
      filter: ["!=", ["get", "via"], ""],
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 220,
        "text-field": ["get", "via"],
        "text-font": TEXT.font,
        "text-size": TEXT.route,
        "text-letter-spacing": 0.08,
        "text-max-angle": 25,
        "text-offset": [0, -0.9],
      },
      paint: {
        "text-color": routeSegmentColor(c),
        "text-halo-color": c.routeCasing,
        "text-halo-width": 1.6,
        "text-opacity": [
          "step",
          ["zoom"],
          1,
          ZOOM.airwayLabels,
          ["case", ["==", ["get", "onAirway"], 1], 0, 1],
        ],
      },
    },
    {
      /* 等待的入航航向，写在跑道形正中（`holdMarks`），不随边转、不写出航的反方向。颜
       * 色随段、压淡一点，和航图一样让线比字显眼。参与避让。 */
      id: "hold-courses",
      type: "symbol",
      source: "route",
      minzoom: ZOOM.holdCourses,
      filter: ["==", ["get", "holdMark"], "course"],
      layout: {
        "text-field": ["get", "text"],
        "text-font": TEXT.font,
        "text-size": TEXT.holdCourse,
      },
      paint: {
        "text-color": routeSegmentColor(c),
        "text-opacity": 0.85,
        "text-halo-color": c.routeCasing,
        "text-halo-width": 1.2,
      },
    },

    // ------------------------------------------------ 在线机组
    {
      /* 高度柱（`lib/extrude.ts` 的 `trafficColumns`）：细柱立到飞机的高度，顶上一块
       * 按高度档着色，自己那架用自己的颜色。 */
      id: "traffic-stalks",
      type: "fill-extrusion",
      source: "traffic3d",
      filter: ["==", ["get", "part"], "stalk"],
      paint: {
        "fill-extrusion-color": [
          "case",
          ["==", ["get", "own"], 1],
          c.own,
          altitudeBandColor(theme),
        ],
        "fill-extrusion-base": 0,
        "fill-extrusion-height": extrudeHeight(["get", "topM"]),
        "fill-extrusion-opacity": EXTRUDE.opacity.stalk,
      },
    },
    {
      id: "traffic-caps",
      type: "fill-extrusion",
      source: "traffic3d",
      filter: ["==", ["get", "part"], "cap"],
      paint: {
        "fill-extrusion-color": [
          "case",
          ["==", ["get", "own"], 1],
          c.own,
          altitudeBandColor(theme),
        ],
        "fill-extrusion-base": extrudeHeight(["get", "baseM"]),
        "fill-extrusion-height": extrudeHeight(["get", "topM"]),
        "fill-extrusion-opacity": EXTRUDE.opacity.cap,
      },
    },
    {
      /* 按高度分色，地面上的小一号、压淡。尺寸的 interpolate 在最外层，地面那一档写
       * 进每个锚点。 */
      id: "traffic",
      type: "symbol",
      source: "traffic",
      layout: {
        "icon-image": AIRCRAFT_ICON,
        // 1 倍长 28 CSS 像素（`AIRCRAFT_SHAPE`）：在飞 18 / 22 / 27，地面约六成半。
        "icon-size": [
          "interpolate",
          ["linear"],
          ["zoom"],
          4,
          ["case", ["==", ["get", "onGround"], 1], 0.42, 0.64],
          7,
          ["case", ["==", ["get", "onGround"], 1], 0.52, 0.79],
          10,
          ["case", ["==", ["get", "onGround"], 1], 0.62, 0.96],
        ],
        "icon-rotate": ["get", "heading"],
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
      },
      paint: {
        "icon-color": altitudeBandColor(theme),
        "icon-opacity": ["case", ["==", ["get", "onGround"], 1], 0.45, 1],
        "icon-halo-color": c.halo,
        "icon-halo-width": 1.5,
      },
    },
    {
      id: "traffic-labels",
      type: "symbol",
      source: "traffic",
      minzoom: ZOOM.trafficLabels,
      filter: ["!=", ["get", "onGround"], 1],
      layout: {
        "text-field": ["concat", ["get", "callsign"], "  ", ["get", "level"]],
        "text-font": TEXT.font,
        "text-size": TEXT.traffic,
        // 上下右左依次试，挤不下换一边；离自己近的先放（`near`，海里）。
        "text-variable-anchor": ["top", "bottom", "right", "left"],
        "text-radial-offset": 1.3,
        "symbol-sort-key": ["get", "near"],
      },
      paint: { "text-color": altitudeBandTextColor(theme, c.halo), ...halo },
    },

    // ------------------------------------------------ 自己
    {
      // 自己的航迹，本次会话攒的（`lib/ownTrack.ts`）。
      id: "own-track",
      type: "line",
      source: "ownTrack",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": c.ownTrack,
        "line-width": ramp(WIDTH.ownTrack),
        "line-opacity": OPACITY.ownTrack,
      },
    },
    {
      /* 自己的航向楔：窄头压在飞机上，朝航向张开。地面上不画（停着的航向没有意义）。 */
      id: "own-wedge",
      type: "symbol",
      source: "own",
      filter: ["!=", ["get", "onGround"], 1],
      layout: {
        "icon-image": OWN_WEDGE_ICON,
        "icon-anchor": "bottom",
        "icon-rotate": ["get", "heading"],
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
      paint: { "icon-color": c.own, "icon-opacity": 0.45 },
    },
    {
      /* 自己那架：最大、最亮、最上，28 / 34 / 40 CSS 像素。标注压得住别人（allow
       * overlap），但别人的标注会绕开它。 */
      id: "own",
      type: "symbol",
      source: "own",
      layout: {
        "icon-image": AIRCRAFT_ICON,
        "icon-size": ramp([
          [4, 1],
          [7, 1.21],
          [10, 1.43],
        ]),
        "icon-rotate": ["get", "heading"],
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
        "text-field": [
          "concat",
          ["get", "callsign"],
          "\n",
          ["to-string", ["get", "altitude"]],
          "ft  ",
          ["to-string", ["get", "groundspeed"]],
          "kt",
        ],
        "text-font": TEXT.font,
        "text-size": TEXT.own,
        /* 航向楔顺着航向伸出去 70 像素：朝南（135°–225°）时它压在下方的标注上，那时
         * 标注挂到飞机上方。 */
        "text-offset": [
          "case",
          headingSouth,
          ["literal", [0, -1.6]],
          ["literal", [0, 1.4]],
        ],
        "text-anchor": ["case", headingSouth, "bottom", "top"],
        "text-line-height": 1.1,
        "text-allow-overlap": true,
      },
      paint: {
        "icon-color": c.own,
        "icon-halo-color": c.halo,
        "icon-halo-width": 2,
        "text-color": c.own,
        "text-halo-color": c.halo,
        "text-halo-width": 1.6,
      },
    },
  ];

  return {
    version: 8,
    sources,
    // 文字要字体源，否则带 text-field 的图层一个字都不画，而且不报错。
    glyphs: "/basemap/fonts/{fontstack}/{range}.pbf",
    layers,
  } as unknown as StyleSpecification;
}

/** 一个图层上随主题可能变的一个属性。 */
export interface ThemedProperty {
  layer: string;
  kind: "paint" | "layout" | "filter";
  name: string;
  value: unknown;
}

/**
 * 这套主题、这份计划下每个图层的 filter 和每个 paint / layout 属性。`RouteMap`
 * 切主题、换计划时逐个对比，有变化才设。**不维护清单**：从 `buildStyle` 直接列，新
 * 图层自动在内。
 */
export function themedProperties(
  theme: Theme,
  routeLegs: readonly string[] = [],
  routeAirports: readonly string[] = [],
  options: StyleOptions = {},
): ThemedProperty[] {
  const out: ThemedProperty[] = [];
  const style = buildStyle(
    theme,
    routeLegs,
    routeAirports,
    options,
  ) as unknown as {
    layers: ChartLayer[];
  };
  for (const layer of style.layers) {
    if (layer.filter !== undefined) {
      out.push({
        layer: layer.id,
        kind: "filter",
        name: "filter",
        value: layer.filter,
      });
    }
    for (const [name, value] of Object.entries(layer.paint ?? {})) {
      out.push({ layer: layer.id, kind: "paint", name, value });
    }
    for (const [name, value] of Object.entries(layer.layout ?? {})) {
      // `visibility` 归开关管（降水层），切主题不许把它改回样式里的初值。
      if (name === "visibility") continue;
      out.push({ layer: layer.id, kind: "layout", name, value });
    }
  }
  return out;
}
