/**
 * 从 R2 里的 PMTiles 归档取一块瓦片。
 *
 * 状态码：
 * - 200：有这块。
 * - 404：文件里没有这块（海面、范围外、超出这一份的最大缩放）。MapLibre 把瓦片的
 *   404 当成没有数据。不回 204：空响应会被解成 1×1 的图，对 raster-dem 是一块错的
 *   高程。
 * - 400：地址不合法。
 * - 503：对象不在。不缓存；地图收到 `error` 事件，挂失败提示。
 *
 * 200 和 404 长缓存（`immutable`），并放进 Cache API，同一块下次不再读 R2。
 */
import { PMTiles, TileType, type RangeResponse, type Source } from "pmtiles";
import { objectKey, parseTilePath } from "./request";

/** R2 绑定里用到的那一点：按范围读对象，对象不在回 null。 */
export interface TileBucket {
  get(
    key: string,
    options: { range: { offset: number; length: number } },
  ): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
}

/** Cache API 里用到的那一点（`caches.default`）。 */
export interface TileCache {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

class ObjectMissing extends Error {
  constructor(key: string) {
    super(`object missing: ${key}`);
  }
}

/** R2 对象当 PMTiles 的 `Source`。 */
export class R2Source implements Source {
  constructor(
    private readonly bucket: TileBucket,
    private readonly key: string,
  ) {}

  getKey(): string {
    return this.key;
  }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const obj = await this.bucket.get(this.key, { range: { offset, length } });
    if (!obj) throw new ObjectMissing(this.key);
    return { data: await obj.arrayBuffer() };
  }
}

/** 打开过的归档，按对象键复用：头和目录 PMTiles 自己缓存着。一个 isolate 一份。 */
const archives = new Map<string, PMTiles>();

const IMMUTABLE = "public, max-age=31536000, immutable";

const CONTENT_TYPE: Partial<Record<TileType, string>> = {
  [TileType.Mvt]: "application/x-protobuf",
  [TileType.Png]: "image/png",
};

async function tileResponse(url: URL, bucket: TileBucket): Promise<Response> {
  const req = parseTilePath(url.pathname);
  if (!req) {
    return Response.json(
      { error: "bad_tile", message: "瓦片地址不合法。" },
      { status: 400 },
    );
  }
  const key = objectKey(req);
  let pmtiles = archives.get(key);
  if (!pmtiles) {
    pmtiles = new PMTiles(new R2Source(bucket, key));
    archives.set(key, pmtiles);
  }
  try {
    const header = await pmtiles.getHeader();
    const tile = await pmtiles.getZxy(req.z, req.x, req.y);
    if (!tile) {
      return new Response(null, {
        status: 404,
        headers: { "cache-control": IMMUTABLE },
      });
    }
    return new Response(tile.data, {
      status: 200,
      headers: {
        "content-type":
          CONTENT_TYPE[header.tileType] ?? "application/octet-stream",
        "cache-control": IMMUTABLE,
      },
    });
  } catch (error) {
    // 任何错误都丢掉这份归档（表里还是它的话）：对象上传之后或换好之后，下次请求重新打开。
    if (archives.get(key) === pmtiles) archives.delete(key);
    if (!(error instanceof ObjectMissing)) throw error;
    return Response.json(
      { error: "tiles_missing", message: "VFR 瓦片文件不在。" },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
}

/** 先查 Cache API，没有再读 R2；200 和 404 写回缓存（`waitUntil` 里，不拖慢响应）。 */
export async function handleTile(
  request: Request,
  bucket: TileBucket,
  cache: TileCache,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
  }
  // 键只取源和路径：查询串不影响瓦片，带上它等于让任何人用 `?x=` 绕过缓存。
  const url = new URL(request.url);
  const cacheKey = new Request(url.origin + url.pathname, { method: "GET" });
  const cached = await cache.match(cacheKey);
  if (cached) return cached;
  const res = await tileResponse(url, bucket);
  if (res.status === 200 || res.status === 404) {
    waitUntil(cache.put(cacheKey, res.clone()));
  }
  return res;
}
