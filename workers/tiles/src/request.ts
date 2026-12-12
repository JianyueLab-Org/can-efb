/**
 * VFR 地面瓦片地址：`/tiles/<ground|dem>@<YYYYMMDD>/z/x/y`。
 *
 * 前端（`src/lib/vfrGround.ts`）按这个格式拼地址；版本写在地址里，所以每块瓦片都不可变。
 */
export const VFR_MAX_ZOOM = 11;

export type TileSetName = "ground" | "dem";

export interface TileRequest {
  name: TileSetName;
  /** 八位构建日期。 */
  version: string;
  z: number;
  x: number;
  y: number;
}

const SET = /^(ground|dem)@(\d{8})$/;
const INT = /^(0|[1-9]\d{0,3})$/;

export function parseTileRequest(
  set?: string,
  z?: string,
  x?: string,
  y?: string,
): TileRequest | null {
  const m = set?.match(SET);
  if (!m || !z || !x || !y) return null;
  if (!INT.test(z) || !INT.test(x) || !INT.test(y)) return null;
  const tz = Number(z);
  const tx = Number(x);
  const ty = Number(y);
  if (tz > VFR_MAX_ZOOM) return null;
  const span = 2 ** tz;
  if (tx >= span || ty >= span) return null;
  return { name: m[1] as TileSetName, version: m[2], z: tz, x: tx, y: ty };
}

/** 从路径解析；不是 `/tiles/<set>/<z>/<x>/<y>` 这个形状就回 null。 */
export function parseTilePath(pathname: string): TileRequest | null {
  const parts = pathname.split("/");
  if (parts.length !== 6 || parts[0] !== "" || parts[1] !== "tiles") {
    return null;
  }
  return parseTileRequest(parts[2], parts[3], parts[4], parts[5]);
}

/** R2 里的对象键。 */
export function objectKey(req: TileRequest): string {
  return `${req.version}/vfr-${req.name}.pmtiles`;
}
