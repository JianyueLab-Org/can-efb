/**
 * 机场标牌：一个场一张，上面一行机场符号加 ICAO，下面四格 D G T A。
 *
 * 场面席位（放行 / 地面 / 塔台）和 ATIS 不再一个席位一个点，而是并到它们那个机场上：
 * 哪一格亮着就是哪个席位有人（格子按席位色，ATIS 琥珀），一眼看得出这个场开到哪一级。
 * Extending 出去的场同样点亮（`atcCoverage.ts` 的 `addExtended`）。
 *
 * 标牌的图不是事先画好的：组合一共 15 种 × 机场数，缺图 resolver 来要时按图片名现画
 * （`components/map/atcTagImage.ts`），图片名里带机场、四格和主题，见 `tagImageId`。
 */
import type { Feature, FeatureCollection } from "geojson";
import type { DatafeedController } from "@/lib/datafeed";
import type { LatLon } from "@/lib/geo";
import type { Theme } from "@/lib/chartStyle";
import { stationField } from "@/lib/airportCodes";
import { facilitySuffix } from "@/lib/atisSectors";

/** 四格自左而右：放行、地面、塔台、ATIS。 */
export const TAG_CELLS = ["D", "G", "T", "A"] as const;

/** 每一格对应的 facility（`lib/atc.ts` 的 `FACILITY_COLORS` 键），画格子颜色用。 */
export const TAG_FACILITIES = [2, 3, 4, 7] as const;

const SUFFIX_CELL: Record<string, number> = { DEL: 0, GND: 1, TWR: 2, ATIS: 3 };
const FACILITY_CELL: Record<number, number> = { 2: 0, 3: 1, 4: 2, 7: 3 };

/** 点标牌时弹哪一个席位：塔台 > 地面 > 放行 > ATIS。 */
const CELL_PRIORITY = [2, 1, 0, 3];

/**
 * 这个席位点亮哪一格，不是场面席位或 ATIS 就是 -1。先认呼号后缀（标错 facility 的
 * `_TWR` 也算塔台，和 `atcCoverage.ts` 的 `isAirportPosition` 一致），再认 facility。
 */
export function tagCell(c: { callsign: string; facility: number }): number {
  return (
    SUFFIX_CELL[facilitySuffix(c.callsign)] ?? FACILITY_CELL[c.facility] ?? -1
  );
}

const TAG_PREFIX = "atc-tag";
const MASK = /^[01]{4}$/;

/**
 * 标牌的图片名：`atc-tag:ZSSS:1011:dark`。样式按同一个格式拼（`tagImageExpression`），
 * 主题在名字里，所以切主题时图片名跟着换、现画新的那一套。
 */
export function tagImageId(icao: string, mask: string, theme: Theme): string {
  return `${TAG_PREFIX}:${icao}:${mask}:${theme}`;
}

/** `tagImageId` 的反方向。不是标牌的图片名给 null，交回别的注册路径。 */
export function parseTagImageId(
  id: string,
): { icao: string; mask: string; theme: Theme } | null {
  const [prefix, icao, mask, theme, ...rest] = id.split(":");
  if (prefix !== TAG_PREFIX || rest.length || !icao) return null;
  if (!mask || !MASK.test(mask)) return null;
  if (theme !== "light" && theme !== "dark") return null;
  return { icao, mask, theme };
}

/** 样式里的 `icon-image`：按要素的 `icao`、`mask` 拼出和 `tagImageId` 一样的名字。 */
export function tagImageExpression(theme: Theme): unknown {
  return [
    "concat",
    `${TAG_PREFIX}:`,
    ["get", "icao"],
    ":",
    ["get", "mask"],
    ":",
    theme,
  ];
}

function parseCoord(value: string): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n !== 0 ? n : null;
}

interface Field {
  icao: string;
  lit: boolean[];
  /** 每一格第一个点亮它的原席位呼号。 */
  stations: (string | null)[];
  /** 机场表查不到时用的坐标：第一个席位自己的。 */
  fallback: [number, number] | null;
}

/**
 * 场面席位、ATIS 和 Extending 出去的场面席位 → 一个场一个标牌。
 *
 * `stations` 里 ATIS 已经记成 facility 7（`buildCoverage` 那样）；不是场面席位也不是
 * ATIS 的跳过。`extended` 是 `addExtended` 的要素：`callsign` 是扩出去的呼号（已经是
 * ICAO），`station` 是原席位，坐标就是那个场。
 *
 * 要素属性：`icao`、`mask`（四个 0/1，D G T A 的顺序）、`station`（点开弹哪一个）。
 * 坐标取机场表，查不到退回第一个席位自己的坐标，两处都没有就不出。
 */
export function buildAtcTags(
  stations: DatafeedController[],
  extended: Feature[],
  airportAt: (icao: string) => LatLon | null,
): FeatureCollection {
  const fields = new Map<string, Field>();

  const add = (
    callsign: string,
    facility: number,
    station: string,
    at: [number, number] | null,
  ) => {
    const cell = tagCell({ callsign, facility });
    if (cell < 0) return;
    const icao = stationField(callsign, true);
    let field = fields.get(icao);
    if (!field) {
      field = {
        icao,
        lit: [false, false, false, false],
        stations: [null, null, null, null],
        fallback: null,
      };
      fields.set(icao, field);
    }
    field.lit[cell] = true;
    field.stations[cell] ??= station;
    field.fallback ??= at;
  };

  for (const c of stations) {
    const lat = parseCoord(c.latitude);
    const lon = parseCoord(c.longitude);
    add(
      c.callsign,
      c.facility,
      c.callsign,
      lat == null || lon == null ? null : [lon, lat],
    );
  }
  for (const f of extended) {
    const p = f.properties ?? {};
    const coordinates =
      f.geometry.type === "Point" ? f.geometry.coordinates : null;
    add(
      String(p.callsign ?? ""),
      Number(p.facility),
      String(p.station ?? p.callsign ?? ""),
      coordinates ? [coordinates[0], coordinates[1]] : null,
    );
  }

  const features: Feature[] = [];
  for (const field of fields.values()) {
    const at = airportAt(field.icao);
    const coordinates = at ? [at[1], at[0]] : field.fallback;
    if (!coordinates) continue;
    const top = CELL_PRIORITY.find((cell) => field.lit[cell]) ?? 0;
    features.push({
      type: "Feature",
      properties: {
        icao: field.icao,
        mask: field.lit.map((on) => (on ? "1" : "0")).join(""),
        station: field.stations[top],
      },
      geometry: { type: "Point", coordinates },
    });
  }
  return { type: "FeatureCollection", features };
}
