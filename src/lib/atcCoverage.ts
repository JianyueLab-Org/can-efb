/**
 * 在线管制的范围：谁管哪一片，画成什么。
 *
 * ## 规则整个取自 can-radar
 *
 * 判据和 can-radar 的 `RadarMap.vue` 一致（`airspaceKeysFor`、`traconFeaturesFor`、
 * `syncTracons`、`syncStations` 里决定画圈的那几行）。那边用 Leaflet 一个图形一个
 * 图形地画，这里把同一套判断收成纯函数，吐出 GeoJSON 交给 MapLibre。改判据先改
 * can-radar，再同步过来 —— 两个站画出来的管制范围必须一样。
 *
 * - **区域 / FSS**（`ownsAirspace`）：VATSpy 边界。呼号按 `firTable.ts` 的最长前缀对
 *   上边界 id（`MEM_22_CTR` → `KZME`，`RJDG_01_CTR` → `RJDG-F01`，`PRC_FSS` → 九
 *   个情报区）。ATC info 写了 `Covering sector - T30` 就只画那几个扇区；写了
 *   `Extending - ZGGG` 就按同一个席位后缀再对一次，加在上面。FSS 不扩。
 * - **进近**：SimAware 的进近多边形。`ZBAA_S_APP` 先找 `ZBAA_S`，再找 `ZBAA`。任何
 *   席位的 Covering / Extending 名字落在进近多边形上，也画。
 * - **都对不上的非场面席位**（实际上就是没有进近多边形的进近）：以视野半径画一个
 *   虚线圈，上限 400 海里。圈是替身，有真几何的就不画圈。
 * - **场面席位**（放行 / 地面 / 塔台）和 **ATIS**：不画点，并进机场标牌（`lib/atcTags.ts`），
 *   一个场一张，四格 D G T A 亮着哪格就是哪个席位有人。
 * - **对不上任何范围的**：点。对不上的不吞掉 —— 位置不准的点至少还说明"有人在"。
 * - **场面席位和进近的 Extending**：`ZSPD_TWR` 写 `Extending - ZSSS`，虹桥的标牌
 *   点亮 T；`ZSPD_APP` 在虹桥标一个 `ZSSS_APP` 的点，另外照上面那条画虹桥的进近多
 *   边形。坐标取机场表（can-radar 的 `extendingFieldsFor` / `addExtended`）。那个
 *   场已经有人登着同一个席位就不标。ATIS 同理（`ZSPD_ATIS` → 虹桥点亮 A）。
 *
 * 标注的位置照 can-radar：区域那块标在第一块边界的外接框中心，进近标在多边形最北的
 * 那个顶点。写的字是这里自己定的：区域写扇区名（`sectorName`），进近写「扇区 APP」，
 * 不写频率（频率在详情卡里）；区域底下另写一行情报区代号，和扇区名相同时不写。
 */
import type { Feature, FeatureCollection, Geometry, Position } from "geojson";
import type { DatafeedController } from "@/lib/datafeed";
import type { LatLon } from "@/lib/geo";
import { isLocalPosition, ownsAirspace } from "@/lib/atc";
import { buildAtcTags } from "@/lib/atcTags";
import { stationField } from "@/lib/airportCodes";
import {
  allowsExtending,
  extendedCallsign,
  facilitySuffix,
  parseAtisSectors,
} from "@/lib/atisSectors";
import {
  boundariesForSectorName,
  firMatch,
  prefersOceanic,
} from "@/lib/firTable";

// ---------------------------------------------------------------- 边界索引

/** VATSpy 边界：id → 它底下的要素（陆上一块、洋区一块，见 `prefersOceanic`）。 */
export type BoundaryIndex = Map<string, Feature[]>;

function isPosition(value: unknown): value is [number, number, ...number[]] {
  return (
    Array.isArray(value) &&
    typeof value[0] === "number" &&
    typeof value[1] === "number"
  );
}

function unwrapPath(path: unknown[]): unknown[] {
  let previous: number | null = null;
  return path.map((value) => {
    if (!isPosition(value)) return value;
    let longitude = value[0];
    if (previous !== null) {
      while (longitude - previous > 180) longitude -= 360;
      while (longitude - previous < -180) longitude += 360;
    }
    previous = longitude;
    return [longitude, ...value.slice(1)];
  });
}

function unwrapCoordinates(value: unknown): unknown {
  if (!Array.isArray(value) || value.length === 0) return value;
  if (isPosition(value[0])) return unwrapPath(value);
  return value.map(unwrapCoordinates);
}

/** Keep each ATC ring continuous when it crosses the antimeridian. */
export function unwrapGeoJsonCollection(
  collection: FeatureCollection,
): FeatureCollection {
  return {
    ...collection,
    features: collection.features.map((feature) => {
      const geometry = feature.geometry;
      if (!geometry || !("coordinates" in geometry)) return feature;
      return {
        ...feature,
        geometry: {
          ...geometry,
          coordinates: unwrapCoordinates(geometry.coordinates),
        },
      } as Feature;
    }),
  };
}

export function indexBoundaries(collection: FeatureCollection): BoundaryIndex {
  const index: BoundaryIndex = new Map();
  for (const feature of collection.features) {
    const p = feature.properties ?? {};
    const id = String(p.ID ?? p.id ?? p.name ?? "");
    if (!id) continue;
    const list = index.get(id) ?? [];
    list.push(feature);
    index.set(id, list);
  }
  return index;
}

function isOceanic(feature: Feature): boolean {
  return String(feature.properties?.oceanic ?? "") === "1";
}

/**
 * 边界 id → 要画的那一块。一个 id 底下挂着陆上、洋区两块时按席位挑（can-radar 的
 * `keysForBoundaryId`）；挑不到用第一块。
 */
function shapesFor(
  ids: string[],
  oceanic: boolean,
  boundaries: BoundaryIndex,
): Feature[] {
  const shapes: Feature[] = [];
  for (const id of ids) {
    const candidates = boundaries.get(id);
    if (!candidates?.length) continue;
    const picked =
      candidates.find((f) => isOceanic(f) === oceanic) ?? candidates[0];
    if (!shapes.includes(picked)) shapes.push(picked);
  }
  return shapes;
}

/** can-radar 的 `airspaceKeysFor`：先 Covering，再呼号，再 Extending。 */
function airspaceShapesFor(
  controller: DatafeedController,
  boundaries: BoundaryIndex,
): Feature[] {
  const oceanic = prefersOceanic(controller.callsign);
  const parsed = parseAtisSectors(controller.text_atis);
  const covering = shapesFor(
    parsed.covering.flatMap((name) =>
      boundariesForSectorName(name, controller.callsign),
    ),
    oceanic,
    boundaries,
  );
  const match = firMatch(controller.callsign);
  const primary = covering.length
    ? covering
    : match
      ? shapesFor(match.boundaries, oceanic, boundaries)
      : [];
  const extra = allowsExtending(controller)
    ? shapesFor(
        parsed.extending.flatMap((name) => {
          const callsign = extendedCallsign(controller.callsign, name);
          return callsign ? (firMatch(callsign)?.boundaries ?? []) : [];
        }),
        oceanic,
        boundaries,
      )
    : [];
  const shapes = [...primary];
  for (const shape of extra) if (!shapes.includes(shape)) shapes.push(shape);
  return shapes;
}

// ---------------------------------------------------------------- 进近索引

/** SimAware 前缀 → 它底下的进近多边形。 */
export type TraconIndex = Map<string, Feature[]>;

export function indexTracons(collection: FeatureCollection): TraconIndex {
  const index: TraconIndex = new Map();
  for (const feature of collection.features) {
    for (const prefix of (feature.properties?.prefix as string[]) ?? []) {
      const key = prefix.toUpperCase();
      const list = index.get(key) ?? [];
      list.push(feature);
      index.set(key, list);
    }
  }
  return index;
}

const FACILITY_APPROACH = 5;

/** `ZBAA_S_APP` 先找 `ZBAA_S`，再找 `ZBAA`。 */
function traconsFor(callsign: string, tracons: TraconIndex): Feature[] {
  const parts = callsign.toUpperCase().split("_");
  for (const candidate of [parts.slice(0, -1).join("_"), parts[0]]) {
    if (!candidate) continue;
    const found = tracons.get(candidate);
    if (found?.length) return found;
  }
  return [];
}

function traconsForName(name: string, tracons: TraconIndex): Feature[] {
  const token = name.toUpperCase().trim();
  if (!token) return [];
  return tracons.get(token) ?? traconsFor(token, tracons);
}

function traconShapesFor(
  controller: DatafeedController,
  tracons: TraconIndex,
): Feature[] {
  const parsed = parseAtisSectors(controller.text_atis);
  const fromCallsign =
    controller.facility === FACILITY_APPROACH
      ? traconsFor(controller.callsign, tracons)
      : [];
  const fromCovering = parsed.covering.flatMap((name) =>
    traconsForName(name, tracons),
  );
  const fromExtending = allowsExtending(controller)
    ? parsed.extending.flatMap((name) => {
        const callsign = extendedCallsign(controller.callsign, name);
        return callsign ? traconsFor(callsign, tracons) : [];
      })
    : [];
  const shapes: Feature[] = [];
  for (const f of [...fromCallsign, ...fromCovering, ...fromExtending]) {
    if (!shapes.includes(f)) shapes.push(f);
  }
  return shapes;
}

/**
 * 要不要去取进近多边形（2.7 MB）。can-radar 的 `wantsTracon`：有进近在线，或者
 * 有 Covering 名字在情报区表里解不出来。
 */
export function wantsTracons(controllers: DatafeedController[]): boolean {
  return controllers.some((c) => {
    if (c.facility === FACILITY_APPROACH) return true;
    return parseAtisSectors(c.text_atis).covering.some(
      (name) => !boundariesForSectorName(name, c.callsign).length,
    );
  });
}

// ---------------------------------------------------------------- 场面席位的 Extending

/**
 * 放行 / 地面 / 塔台 / ATIS，按 facility 或呼号后缀认（can-radar 的
 * `isAirportPosition`）：标错 facility 的 `_TWR` 也算。
 */
function isAirportPosition(c: DatafeedController): boolean {
  const suffix = facilitySuffix(c.callsign);
  return (
    isLocalPosition(c.facility) ||
    suffix === "DEL" ||
    suffix === "GND" ||
    suffix === "TWR" ||
    suffix === "ATIS"
  );
}

/**
 * Extending 名单落在哪几个机场，自己那一场跳过。
 *
 * 三字码的备用写法（`IsPseudo=1`）只给场面席位认，和 can-radar 一样：那批假行里
 * 混着进近的代码（`SCT` 挂在 KLAX 上），进近只查真的那张表。
 */
function extendingFieldsFor(c: DatafeedController): string[] {
  if (!allowsExtending(c)) return [];
  if (!facilitySuffix(c.callsign)) return [];
  const local = isAirportPosition(c);
  const self = stationField(c.callsign, local);
  const fields: string[] = [];
  for (const name of parseAtisSectors(c.text_atis).extending) {
    const callsign = extendedCallsign(c.callsign, name);
    if (!callsign) continue;
    const field = stationField(callsign, local);
    if (!field || field === self || fields.includes(field)) continue;
    fields.push(field);
  }
  return fields;
}

/** 那个场已经有人登着同一个席位（同后缀）。 */
function fieldHasSamePosition(
  field: string,
  c: DatafeedController,
  controllers: DatafeedController[],
): boolean {
  const suffix = facilitySuffix(c.callsign);
  const local = isAirportPosition(c);
  return controllers.some(
    (other) =>
      other.callsign !== c.callsign &&
      facilitySuffix(other.callsign) === suffix &&
      stationField(other.callsign, local) === field,
  );
}

/**
 * 要不要去取机场坐标表（连带三字码表）：机场标牌要落在机场上，所以有场面席位或 ATIS
 * 在线就取；此外区域 / FSS 以外的席位写了 Extending 也取。
 */
export function wantsAirportCoords(
  controllers: DatafeedController[],
  atis: DatafeedController[] = [],
): boolean {
  return (
    atis.length > 0 ||
    controllers.some(
      (c) =>
        isAirportPosition(c) ||
        (!ownsAirspace(c.facility) &&
          parseAtisSectors(c.text_atis).extending.length > 0),
    )
  );
}

/**
 * 标牌上的扇区名：呼号去掉最后那段席位后缀，下划线换空格。`ZGZU_W_CTR` → `ZGZU W`，
 * `ZBPE_CTR` → `ZBPE`，`PRC_FSS` → `PRC`。没有后缀的原样（大写）。
 */
export function sectorName(callsign: string): string {
  const parts = callsign
    .toUpperCase()
    .trim()
    .replace(/_+/g, "_")
    .split("_")
    .filter(Boolean);
  if (parts.length >= 2) parts.pop();
  return parts.join(" ");
}

/** 边界 id 的情报区那一段：`RJTG-T30` → `RJTG`。 */
function firIdOf(shape: Feature): string {
  const p = shape.properties ?? {};
  return String(p.ID ?? p.id ?? "").split("-")[0] ?? "";
}

// ---------------------------------------------------------------- 几何小件

function eachPosition(geometry: Geometry, visit: (p: Position) => void) {
  const walk = (node: unknown) => {
    if (!Array.isArray(node)) return;
    if (typeof node[0] === "number" && typeof node[1] === "number") {
      visit(node as Position);
      return;
    }
    for (const child of node) walk(child);
  };
  walk((geometry as { coordinates?: unknown }).coordinates);
}

/** 外接框中心。can-radar 标区域用的是 `getBounds().getCenter()`，同一个点。 */
function boundsCenter(feature: Feature): Position | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  eachPosition(feature.geometry, ([x, y]) => {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  });
  return Number.isFinite(minX) ? [(minX + maxX) / 2, (minY + maxY) / 2] : null;
}

/** 最北的顶点。can-radar 的 `traconLabel`。 */
function northernmost(features: Feature[]): Position | null {
  let best: Position | null = null;
  for (const f of features) {
    eachPosition(f.geometry, (p) => {
      if (!best || p[1] > best[1]) best = [p[0], p[1]];
    });
  }
  return best;
}

/** can-radar 的 `MAX_RANGE_NM`：有人把视野开到上千海里，圈不该盖住半个大洲。 */
export const MAX_RANGE_NM = 400;

const EARTH_RADIUS_NM = 3440.065;

/** 以 (lat, lon) 为圆心、nm 为半径的圆，大圆距离，64 段。 */
export function rangeCircle(lat: number, lon: number, nm: number): Position[] {
  const rad = Math.PI / 180;
  const d = nm / EARTH_RADIUS_NM;
  const lat1 = lat * rad;
  const lon1 = lon * rad;
  const ring: Position[] = [];
  for (let i = 0; i <= 64; i++) {
    const bearing = ((i % 64) / 64) * 2 * Math.PI;
    const lat2 = Math.asin(
      Math.sin(lat1) * Math.cos(d) +
        Math.cos(lat1) * Math.sin(d) * Math.cos(bearing),
    );
    const lon2 =
      lon1 +
      Math.atan2(
        Math.sin(bearing) * Math.sin(d) * Math.cos(lat1),
        Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
      );
    ring.push([lon2 / rad, lat2 / rad]);
  }
  return ring;
}

function parseCoord(value: string): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n !== 0 ? n : null;
}

// ---------------------------------------------------------------- 合起来

export type AreaKind = "fir" | "tracon" | "ring";

/** 标注的种类：标牌（`fir` / `tracon`），和区域标牌底下那行情报区代号（`firName`）。 */
export type LabelKind = "fir" | "tracon" | "firName";

export interface Coverage {
  /** 范围：`kind` 是 `fir` / `tracon` / `ring`，另带 `callsign`、`frequency`、`facility`。 */
  areas: FeatureCollection;
  /**
   * 范围的标注点，`kind` 见 `LabelKind`。`fir` 标在外接框中心，`label` 是扇区名；
   * `firName` 落在同一个点上，`label` 是情报区代号，样式把它挂到标牌下面；`tracon`
   * 标在最北的顶点，`label` 是「扇区 APP」，样式把它挂到那个顶点上方。
   */
  labels: FeatureCollection;
  /** 仍然画成点的席位：对不上任何范围的（多半是没有进近多边形的进近）。 */
  points: DatafeedController[];
  /**
   * 进近 Extending 出去的那些点，已经是要素：`callsign` 是扩出去的呼号
   * （`ZSSS_APP`），`frequency`、`facility` 跟原席位。场面席位和 ATIS 的进 `tags`。
   */
  extended: FeatureCollection;
  /** 机场标牌，`lib/atcTags.ts` 的 `buildAtcTags`。 */
  tags: FeatureCollection;
}

/**
 * `buildCoverage` 读到的那几项，拼成一个串。两轮的串相同，画出来的范围、标注和点就
 * 相同 —— 实时那层每 30 秒取一次，而管制席位大多一整晚不变，每轮都把情报区多边形
 * 重新灌给 MapLibre 是白做一次整层重建。
 *
 * 只拿 `buildCoverage` 和要素属性真正读的字段：`logon_time` 这类每轮都一样、或者和画
 * 法无关的字段放进来，只会让它永远不命中。
 */
export function coverageKey(
  controllers: DatafeedController[],
  atis: DatafeedController[] = [],
): string {
  const pick = (c: DatafeedController) => [
    c.callsign,
    c.facility,
    c.frequency,
    c.latitude,
    c.longitude,
    c.visual_range ?? null,
    c.text_atis,
  ];
  return JSON.stringify([controllers.map(pick), atis.map(pick)]);
}

/**
 * 在线席位 → 范围、标注、点。
 *
 * 两份索引都可以是 null（还没取到、取失败）：那时对应的范围画不出来，席位退回画点
 * 或画圈，不会消失。`airportAt` 同理，查不到坐标就不出 Extending 的标牌。
 *
 * `atis` 是 datafeed 的 `atis` 数组。**认 ATIS 看它来自哪个数组，不看 facility**
 * （一条 ATIS 连接的 facility 不一定是 7），所以单独传进来，一律记成 7，点亮机场
 * 标牌的 A 格，不画范围也不画圈 —— 和 can-radar 的 `groupStations` 一样。
 */
export function buildCoverage(
  controllers: DatafeedController[],
  boundaries: BoundaryIndex | null,
  tracons: TraconIndex | null,
  airportAt: (icao: string) => LatLon | null = () => null,
  atis: DatafeedController[] = [],
): Coverage {
  const areas: Feature[] = [];
  const labels: Feature[] = [];
  const points: DatafeedController[] = [];
  const extended: Feature[] = [];
  /** 进机场标牌的：场面席位、ATIS，和它们 Extending 出去的要素。 */
  const local: DatafeedController[] = [];
  const localExtended: Feature[] = [];
  const online = new Set(controllers.map((c) => c.callsign.toUpperCase()));
  const everyone = [...controllers, ...atis];

  /** Extending 出去的标牌，落在扩到的那个机场上（can-radar 的 `addExtended`）。 */
  const addExtended = (c: DatafeedController) => {
    const into = isAirportPosition(c) ? localExtended : extended;
    for (const field of extendingFieldsFor(c)) {
      if (fieldHasSamePosition(field, c, everyone)) continue;
      const at = airportAt(field);
      if (!at) continue;
      into.push({
        type: "Feature",
        properties: {
          callsign: extendedCallsign(c.callsign, field),
          station: c.callsign,
          frequency: c.frequency,
          facility: c.facility,
        },
        geometry: { type: "Point", coordinates: [at[1], at[0]] },
      });
    }
  };

  const area = (c: DatafeedController, shape: Feature, kind: AreaKind) =>
    areas.push({
      type: "Feature",
      properties: {
        kind,
        callsign: c.callsign,
        station: c.callsign,
        frequency: c.frequency,
        facility: c.facility,
      },
      geometry: shape.geometry,
    });
  const label = (
    c: DatafeedController,
    at: Position | null,
    kind: LabelKind,
    text: string,
  ) => {
    if (!at) return;
    labels.push({
      type: "Feature",
      properties: {
        label: text,
        station: c.callsign,
        facility: c.facility,
        kind,
      },
      geometry: { type: "Point", coordinates: at },
    });
  };
  /** 区域标牌，底下再写一行情报区代号（和标牌同字时不写，免得一个 `ZMUB` 写两遍）。 */
  const firLabel = (
    c: DatafeedController,
    shape: Feature,
    callsign: string,
  ) => {
    const at = boundsCenter(shape);
    const text = sectorName(callsign);
    label(c, at, "fir", text);
    const fir = firIdOf(shape);
    if (fir && fir !== text) label(c, at, "firName", fir);
  };

  for (const c of controllers) {
    let drawn = false;

    if (ownsAirspace(c.facility) && boundaries) {
      const shapes = airspaceShapesFor(c, boundaries);
      if (shapes.length) {
        drawn = true;
        for (const shape of shapes) area(c, shape, "fir");
        firLabel(c, shapes[0], c.callsign);
        // Extending 出去的那几块各标一个「扩出去的呼号」，除非那个呼号本人在线，
        // 或者它就是自己那块（can-radar 的 `syncSectorTags`）。
        if (allowsExtending(c)) {
          const oceanic = prefersOceanic(c.callsign);
          for (const name of parseAtisSectors(c.text_atis).extending) {
            const callsign = extendedCallsign(c.callsign, name);
            if (!callsign || online.has(callsign)) continue;
            const [shape] = shapesFor(
              firMatch(callsign)?.boundaries ?? [],
              oceanic,
              boundaries,
            );
            if (!shape || shape === shapes[0]) continue;
            firLabel(c, shape, callsign);
          }
        }
      }
    }

    const airport = isAirportPosition(c);

    if (tracons) {
      const shapes = traconShapesFor(c, tracons);
      if (shapes.length) {
        for (const shape of shapes) area(c, shape, "tracon");
        // 场面席位的标牌留在机场上：Extending 到一个有进近多边形的场时，can-radar
        // 同样画那块多边形，但塔台的标牌不挪过去。
        if (!drawn && !airport) {
          label(
            c,
            northernmost(shapes),
            "tracon",
            `${sectorName(c.callsign)} APP`,
          );
        }
        drawn = true;
      }
    }

    // 场面席位和进近的 Extending 标牌。区域 / FSS 走上面边界那条，不在这里。
    if (!ownsAirspace(c.facility)) addExtended(c);

    if (airport) {
      local.push(c);
      continue;
    }
    if (drawn) continue;
    points.push(c);

    // 圈是替身：场面席位上面已经走了，区域 / FSS 对不上边界时也不画（can-radar 里
    // 它们根本不进画圈那一段）。
    if (ownsAirspace(c.facility)) continue;
    const nm = Math.min(c.visual_range ?? 0, MAX_RANGE_NM);
    const lat = parseCoord(c.latitude);
    const lon = parseCoord(c.longitude);
    if (nm <= 0 || lat == null || lon == null) continue;
    area(
      c,
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Polygon", coordinates: [rangeCircle(lat, lon, nm)] },
      },
      "ring",
    );
  }

  for (const a of atis) {
    const station = { ...a, facility: 7 };
    local.push(station);
    addExtended(station);
  }

  return {
    areas: { type: "FeatureCollection", features: areas },
    labels: { type: "FeatureCollection", features: labels },
    points,
    extended: { type: "FeatureCollection", features: extended },
    tags: buildAtcTags(local, localExtended, airportAt),
  };
}
