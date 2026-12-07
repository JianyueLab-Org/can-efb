/**
 * 大洋航迹（NAT / PACOTS），来自 can-db 的 `/aip/oceanic-tracks`。
 *
 * 权限在 can-db 那边判（`aipAccess >= 1 || rating >= 8`，没登录 401、没权限 403），
 * 这里不抄。错误信息照 `lib/aip.ts` 的写法带上状态码，`isDenied` 才认得出被拒。
 *
 * **几何原样画。** can-db 在航迹跨 ±180 或中间有没解析出来的点时给 MultiLineString，
 * 断开的地方就是不知道怎么飞的地方 —— 连起来等于在图上编一段航迹。
 */
import type { Feature, FeatureCollection, GeoJsonProperties } from "geojson";
import { dbFetch } from "@/lib/naip";

export type OceanicSystem = "NAT" | "PACOTS";

/**
 * 两套航迹的颜色，**和 can-radar 是同一对**，深浅主题也不换：同一条航迹在两个站上
 * 换了颜色，看的人会以为是两件事。青和橙在海面底色上都读得出，也不撞航路的蓝灰、
 * 情报区的绿和计划航线的品红。
 */
export const OCEANIC_COLORS: Record<OceanicSystem, string> = {
  NAT: "#0b8ea0",
  PACOTS: "#e8590c",
};

/** 打开时多久重取一次。航迹一天发几版，一刻钟足够跟上。 */
export const OCEANIC_REFRESH_MS = 15 * 60_000;

/** 上图的属性：全是字符串。点出来的要素里，数组属性会变成 JSON 串。 */
export interface OceanicProps {
  system: string;
  trackId: string;
  levels: string;
  validFrom: string;
  validTo: string;
}

export function formatFlightLevels(levels: readonly number[]): string {
  return levels.length ? levels.map((fl) => `FL${fl}`).join(" / ") : "—";
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function utcParts(iso: string): { day: string; time: string } | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return {
    day: `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    time: `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}Z`,
  };
}

/** `12-07 1130Z – 1900Z`；跨天时两头都写日期。 */
export function formatValidity(from: string, to: string): string {
  const a = utcParts(from);
  const b = utcParts(to);
  if (!a || !b) return "—";
  const end = a.day === b.day ? b.time : `${b.day} ${b.time}`;
  return `${a.day} ${a.time} – ${end}`;
}

function hasCoordinates(feature: Feature): boolean {
  const g = feature.geometry;
  if (g?.type === "LineString") return g.coordinates.length >= 2;
  if (g?.type === "MultiLineString") {
    return g.coordinates.some((part) => part.length >= 2);
  }
  return false;
}

/** 拆好信封的要素集合 → 上图的要素：几何不动，属性压平。 */
export function toOceanicFeatures(
  collection: FeatureCollection,
): FeatureCollection {
  const features: Feature[] = [];
  for (const feature of collection.features ?? []) {
    if (!hasCoordinates(feature)) continue;
    const p = feature.properties ?? {};
    const props: OceanicProps = {
      system: String(p.system ?? ""),
      trackId: String(p.trackId ?? ""),
      levels: formatFlightLevels(
        Array.isArray(p.flightLevels) ? p.flightLevels : [],
      ),
      validFrom: String(p.validFrom ?? ""),
      validTo: String(p.validTo ?? ""),
    };
    features.push({
      type: "Feature",
      geometry: feature.geometry,
      properties: { ...props },
    });
  }
  return { type: "FeatureCollection", features };
}

export async function fetchOceanicTracks(): Promise<FeatureCollection> {
  const response = await dbFetch("aip/oceanic-tracks");
  if (!response.ok) throw new Error(`oceanic-tracks: ${response.status}`);
  const body = (await response.json()) as { data?: FeatureCollection };
  return toOceanicFeatures(
    body?.data ?? { type: "FeatureCollection", features: [] },
  );
}

export interface OceanicPopupText {
  flightLevels: string;
  valid: string;
}

export interface OceanicPopup {
  title: string;
  system: string;
  rows: [label: string, value: string][];
}

/** 点中一条航迹时弹出来的那几行。读的是 `toOceanicFeatures` 压平之后的属性。 */
export function oceanicPopup(
  props: GeoJsonProperties,
  text: OceanicPopupText,
): OceanicPopup {
  const p = props ?? {};
  const system = String(p.system ?? "");
  return {
    title: `${system} ${String(p.trackId ?? "")}`.trim(),
    system,
    rows: [
      [text.flightLevels, String(p.levels ?? "—")],
      [
        text.valid,
        formatValidity(String(p.validFrom ?? ""), String(p.validTo ?? "")),
      ],
    ],
  };
}
