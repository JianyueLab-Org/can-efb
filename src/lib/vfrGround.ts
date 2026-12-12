/**
 * VFR 地面底图：两个 source 的名字、瓦片地址、署名、失败判定。
 *
 * 瓦片来自本站域名下的 `/tiles/`，由 Cloudflare Worker 应答（`workers/tiles/`）。地址写**绝对**的：矢量瓦片
 * 在 MapLibre 的 worker 里取，worker 的基地址是 blob:，相对地址解析不出来。
 */
export const VFR_GROUND_SOURCE = "vfr-ground";
export const VFR_DEM_SOURCE = "vfr-dem";
export const VFR_GROUND_MAX_ZOOM = 11;
/** 地形只做到 z9，再往上 MapLibre 放大 z9 那一块，晕渲照样平滑。 */
export const VFR_DEM_MAX_ZOOM = 9;

export function vfrTileUrl(
  set: "ground" | "dem",
  version: string,
  origin: string,
): string {
  return `${origin}/tiles/${set}@${version}/{z}/{x}/{y}`;
}

/** 署名是许可条款：OSM 是 ODbL，Copernicus DEM 要求写明出处。按 HTML 进。 */
export const VFR_ATTRIBUTION =
  '<a href="https://www.openstreetmap.org/copyright" target="_blank" ' +
  'rel="noreferrer">© OpenStreetMap contributors</a> · ' +
  "Copernicus DEM GLO-90 © DLR e.V., © Airbus, provided under COPERNICUS " +
  "by the European Union and ESA";

/**
 * 地图 `error` 事件是不是地面瓦片没取到。404 MapLibre 自己咽掉（那是没有这一块），
 * 平移时取消的请求不算；503（文件不在）、400（版本没配）、网络错误都算。
 */
export function isVfrTileFailure(event: {
  sourceId?: unknown;
  error?: unknown;
}): boolean {
  if (event.sourceId !== VFR_GROUND_SOURCE && event.sourceId !== VFR_DEM_SOURCE)
    return false;
  const error = event.error as { name?: unknown } | undefined;
  return error?.name !== "AbortError";
}
