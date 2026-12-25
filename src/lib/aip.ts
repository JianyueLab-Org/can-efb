import type { Feature, FeatureCollection, Position } from "geojson";
import { dbFetch } from "@/lib/naip";

/**
 * 导航台与空域：从 can-db 取回来，转成地图能画的东西。
 *
 * 和 `lib/airways.ts` 是同一条路子（走本站的 can-db 反代、失败抛出而不是给空
 * 图）。分成两个文件是因为它们是两批独立的图层，各自可以单独开关。
 */

// ---------------------------------------------------------------- 导航台

/**
 * 拆信封。can-db 大部分接口包着 `{status, data}`，少数裸奔 —— 两种都收，调用方
 * 只面对一种形状。
 *
 * 拿 `unknown` 进来再收窄，而不是写一个 `{data?: T[]} & T[]` 的交叉类型：那种写
 * 法在 `Array.isArray` 收窄之后就访问不到 `.data` 了，编译器是对的，是类型写错
 * 了。
 */
export function unwrapList<T>(body: unknown): T[] {
  if (Array.isArray(body)) return body as T[];
  const data = (body as { data?: unknown })?.data;
  return Array.isArray(data) ? (data as T[]) : [];
}

export interface Navaid {
  ident: string;
  kind: string | null;
  name: string | null;
  lat: number;
  lon: number;
  /** VOR/DME 用兆赫。 */
  freqMhz: number | null;
  /** NDB 用千赫。 */
  freqKhz: number | null;
  channel: string | null;
  magVar: number | null;
  /** **米。** */
  elevM: number | null;
  servedAirport: string | null;
  inAirway: boolean;
}

export async function fetchNavaids(bbox?: string): Promise<Navaid[]> {
  const response = await dbFetch(
    bbox ? `aip/navaids?bbox=${encodeURIComponent(bbox)}` : "aip/navaids",
  );
  if (!response.ok) throw new Error(`navaids: ${response.status}`);
  return unwrapList<Navaid>(await response.json());
}

/**
 * 导航台的标注，形如 `YANGZHOU D 113.1 SJD`。
 *
 * 这个格式是照航图上的写法来的：**台名 · D 频率 · 识别码**。`D` 是 DME —— 只有
 * 带兆赫频率的才这么写；NDB 只有千赫，写成 `名字 识别码 频率`，不冒充 DME。
 *
 * 频率不补零也不四舍五入：汇编上印的是 `113` 就是 `113`，印的是 `113.1` 就是
 * `113.1`。把 113 显示成 113.0 是在原文上添东西，而频率是要照着调的。
 */
/** 同一个台在两块里各出现一次时认出来：代号、类别、位置都一样。 */
export function navaidKey(n: Navaid): string {
  return `${n.ident}|${n.kind ?? ""}|${n.lat}|${n.lon}`;
}

export function navaidLabel(n: Navaid): string {
  const name = n.name ?? n.ident;
  if (n.freqMhz != null) return `${name} D ${n.freqMhz} ${n.ident}`;
  if (n.freqKhz != null) return `${name} ${n.ident} ${n.freqKhz}`;
  return `${name} ${n.ident}`;
}

/**
 * 导航台的图上类别，决定画哪个符号、从哪一级缩放开始出现。
 *
 * can-db 里 `kind` 的实际取值（查自它的两个导入脚本和 NAIP 2609 原表）：
 *
 * | 来源                          | 取值                              |
 * | ----------------------------- | --------------------------------- |
 * | NAIP `VOR.csv` 的 `CODE_TYPE` | `VOR/DME`（362 个，全部）         |
 * | NAIP `NDB.csv`                | `NDB`（77 个）                    |
 * | Navigraph（`build-navdata`）  | `VOR`、`VOR/DME`、`DME`、`NDB`    |
 *
 * `TACAN`、`VORTAC` 今天库里没有，按 AIXM 的写法预留。认不出的归 `other`，画一个
 * 不冒充任何台型的通用符号。
 */
export type NavaidClass =
  | "vor"
  | "vordme"
  | "dme"
  | "tacan"
  | "vortac"
  | "ndb"
  | "other";

export function navaidClass(kind: string | null | undefined): NavaidClass {
  const k = (kind ?? "").toUpperCase().replace(/\s+/g, "");
  if (!k) return "other";
  if (k.includes("NDB")) return "ndb";
  if (k.includes("VORTAC")) return "vortac";
  if (k.includes("TACAN")) return "tacan";
  if (k.includes("VOR") && k.includes("DME")) return "vordme";
  if (k.includes("VOR")) return "vor";
  if (k.includes("DME")) return "dme";
  return "other";
}

/**
 * 缩放上的两档：VOR 一族中等缩放出现，NDB、单独的 DME 和认不出的放大后才出现。
 * 门槛在 `lib/chartStyle.ts` 的 `ZOOM`。
 */
export function navaidTier(cls: NavaidClass): "vor" | "minor" {
  return cls === "vor" ||
    cls === "vordme" ||
    cls === "vortac" ||
    cls === "tacan"
    ? "vor"
    : "minor";
}

export function toNavaidPoints(list: Navaid[]): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: list.map((n) => {
      const cls = navaidClass(n.kind);
      return {
        type: "Feature",
        properties: {
          ident: n.ident,
          /* 计划经过的台靠它认（`lib/routeGeometry.ts` 的 `planPointsOnChart`）。 */
          key: navaidKey(n),
          label: navaidLabel(n),
          cls,
          tier: navaidTier(cls),
        },
        geometry: { type: "Point", coordinates: [n.lon, n.lat] },
      };
    }),
  };
}

// ---------------------------------------------------------------- 空域

export type AirspaceFamily = "fir" | "restricted" | "special" | "controlled";

export interface Airspace {
  family: string;
  code: string | null;
  kind: string | null;
  localType: string | null;
  name: string | null;
  reason: string | null;
  activeTime: string | null;
  note: string | null;
  /** **米。** 图上标的是英尺，换算见 verticalLabel。 */
  lowerM: number | null;
  upperM: number | null;
  /**
   * **这串顶点围不出真正的边界，不要照着画。**
   *
   * 汇编对一部分空域只发布了边界的一段：有的从某个「国境点」起沿国境线走，而国境
   * 线不在数据里；有的含圆弧段，而顶点表只能表达折线。照 seq 闭合成环的结果是一
   * 条**看起来合理的错边界** —— 它不报错，所以必须靠这个标记挡住。
   *
   * 当前周期里 29 个区域管制区有 13 个是 true，全是沿边的那些。判断在 can-db 的
   * 导入期做（迁移 0023），这边只负责不画。
   */
  geometryPartial?: boolean;
  /** "polygon" 或 "circle"。 */
  shape: string;
  centreLat: number | null;
  centreLon: number | null;
  radiusKm: number | null;
  /** [lat, lon]，已按 seq 排好；circle 的是空的。 */
  vertices: [number, number][];
  airac: string;
}

export async function fetchAirspaces(
  family: AirspaceFamily,
  bbox?: string,
): Promise<Airspace[]> {
  const box = bbox ? `&bbox=${encodeURIComponent(bbox)}` : "";
  const response = await dbFetch(`aip/airspaces?family=${family}${box}`);
  if (!response.ok) throw new Error(`airspaces ${family}: ${response.status}`);
  return unwrapList<Airspace>(await response.json());
}

/**
 * 同一块空域在两块里各出现一次时认出来。can-db 的空域没有 id，按它自己的实体属性加
 * 几何认：几何一样的同名空域就是同一块。
 */
export function airspaceKey(a: Airspace): string {
  const first = a.vertices[0] ?? [a.centreLat, a.centreLon];
  return [
    a.family,
    a.kind,
    a.code,
    a.name,
    a.lowerM,
    a.upperM,
    a.shape,
    a.radiusKm,
    a.vertices.length,
    first.join(","),
  ].join("|");
}

/** 米 → 英尺。航图标的是英尺，库里存的是米。 */
const FT_PER_M = 3.280839895;

/**
 * 垂直范围标注，形如 `GND-41100`、`19700-41100`。
 *
 * **单位要换**：库里是米（汇编按米发布），航图标英尺。换算只写在这一处 —— 散在
 * 各个组件里迟早有一处忘了乘，而那种错误画出来完全正常。
 *
 * 下限为 0 或空写 `GND`（地面），上限为空写 `UNLTD`（不封顶）—— 这两个词是航图
 * 上的写法，不是我发明的缩写。
 */
export function verticalLabel(a: Airspace): string {
  const lower =
    a.lowerM == null || a.lowerM === 0
      ? "GND"
      : String(Math.round(a.lowerM * FT_PER_M));
  const upper =
    a.upperM == null || a.upperM === 0
      ? "UNLTD"
      : String(Math.round(a.upperM * FT_PER_M));
  return `${lower}-${upper}`;
}

/**
 * 圆形空域转成多边形。
 *
 * **不能当成「顶点还没导进来」跳过**：汇编里相当一部分禁区、危险区就是用圆心加
 * 半径发布的，跳过它们等于屏幕上缺一块空域而没有任何报错。
 *
 * 64 段：在这张图的缩放范围内，再细肉眼看不出，再粗能看出多边形的角。
 */
function circleRing(
  lat: number,
  lon: number,
  radiusKm: number,
  segments = 64,
): Position[] {
  const ring: Position[] = [];
  // 一度纬度约 111.32 km；经度要按纬度收窄，否则高纬度上圆会被压扁成椭圆。
  const dLat = radiusKm / 111.32;
  const dLon = radiusKm / (111.32 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= segments; i++) {
    const t = (i / segments) * 2 * Math.PI;
    ring.push([lon + dLon * Math.cos(t), lat + dLat * Math.sin(t)]);
  }
  return ring;
}

/**
 * 空域转成多边形要素。
 *
 * 顶点不足以成面的（少于 3 个）直接丢掉：画一条线冒充一块空域，比不画糟得多。
 */
/**
 * 管制空域的四个 `kind`。
 *
 * `CTA`/`APP` 是**父区**（区域管制区、进近管制区），`*_SECTOR` 是它们内部的席位
 * 划分。数目差得很远：29 个区域管制区被切成 307 个扇区，50 个进近管制区被切成
 * 287 个。
 *
 * 全画出来是每个父区一圈外框加几条内部分割线，叠成一张网 —— 那是管制席位的图，不
 * 是飞行员看的航图。can-radar 对 VATSpy 的子扇区也是同一个判断。
 */
export type ControlledKind = "CTA" | "APP";

/**
 * 图层分色用的类别。见要素属性里的 `cls`。
 *
 * 映射按 can-db 的实际取值定（NAIP 2609 原表 `RESTRICTED.csv`，经 `build-naip.mjs`
 * 原样进 `kind` / `local_type`）：
 *
 * | family       | kind | local_type | cls          | 数量 |
 * | ------------ | ---- | ---------- | ------------ | ---- |
 * | `restricted` | `P`  | 禁区       | `prohibited` | 1    |
 * | `restricted` | `R`  | 限制区     | `restricted` | 47   |
 * | `restricted` | `D`  | 危险区     | `danger`     | 11   |
 * | `special`    | `HAS`| 等待空域   | `other`      | 3    |
 * | `controlled` | `CTA`|            | `ctr`        |      |
 * | `controlled` | `APP`|            | `app`        |      |
 *
 * `kind` 缺席时退到 `local_type` 的中文名。`restricted` 族里两者都认不出的按限制区
 * 画 —— 少画一个禁区的斜线比把它画成普通扇区安全。
 */
export type AirspaceClass =
  | "ctr"
  | "app"
  | "restricted"
  | "prohibited"
  | "danger"
  | "other";

export function airspaceClass(
  a: Pick<Airspace, "family" | "kind" | "localType">,
): AirspaceClass {
  const kind = (a.kind ?? "").toUpperCase();
  const local = a.localType ?? "";
  if (kind === "P" || local.includes("禁区")) return "prohibited";
  if (kind === "D" || local.includes("危险区")) return "danger";
  if (kind === "R" || local.includes("限制区")) return "restricted";
  if (a.family === "restricted") return "restricted";
  if (kind === "CTA") return "ctr";
  if (kind === "APP") return "app";
  return "other";
}

/** 只留某一类父区。见 ControlledKind。 */
export function onlyParents(
  list: Airspace[],
  kind: ControlledKind,
): Airspace[] {
  return list.filter((a) => a.kind === kind);
}

/**
 * 空域转成多边形要素。
 *
 * **`geometryPartial` 的直接丢掉**，见那个字段的说明：画出来是一条看起来合理的错
 * 边界，而少画一块是诚实的、画错一块不是。丢掉多少条会被返回，好让界面说出来 ——
 * 静默地少画和静默地画错一样糟。
 */
export function toAirspacePolygons(list: Airspace[]): {
  features: FeatureCollection;
  skipped: number;
} {
  const features: Feature[] = [];
  let dropped = 0;
  let skipped = 0;

  for (const a of list) {
    if (a.geometryPartial) {
      skipped++;
      continue;
    }
    let ring: Position[] | null = null;

    if (
      a.shape === "circle" &&
      a.centreLat != null &&
      a.centreLon != null &&
      a.radiusKm
    ) {
      ring = circleRing(a.centreLat, a.centreLon, a.radiusKm);
    } else if (a.vertices.length >= 3) {
      // vertices 是 [lat, lon]，GeoJSON 要 [lon, lat]。
      ring = a.vertices.map(([lat, lon]) => [lon, lat] as Position);
      // 环必须闭合。
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) ring.push(first);
    }

    if (!ring) {
      dropped++;
      continue;
    }

    features.push({
      type: "Feature",
      properties: {
        family: a.family,
        // 画图用的分类。`family` 分不出区域和进近 —— 两者都是 controlled，靠
        // `kind` 才分得开，而图上它们是两种不同的东西（一个是巡航段归谁管，一个
        // 是进离场归谁管）。
        cls: airspaceClass(a),
        code: a.code ?? a.name ?? "",
        localType: a.localType ?? "",
        vertical: verticalLabel(a),
        // 倾斜视角的立体块用（`airspace-volume`），米。上限缺席时样式按不封顶处理。
        lowerM: a.lowerM ?? 0,
        upperM: a.upperM ?? 0,
        activeTime: a.activeTime ?? "",
      },
      geometry: { type: "Polygon", coordinates: [ring] },
    });
  }

  if (dropped) {
    console.warn(`[efb:map] 空域没有可用几何，丢弃 ${dropped} 块`);
  }
  if (skipped) {
    console.warn(
      `[efb:map] ${skipped} 块空域的边界在汇编里不完整（沿国境线或含圆弧），未绘制`,
    );
  }
  return { features: { type: "FeatureCollection", features }, skipped };
}
