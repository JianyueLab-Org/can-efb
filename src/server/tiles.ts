/**
 * VFR 地面瓦片：从 PMTiles 归档里取一块。
 *
 * 归档在 `<VFR_TILES_DIR>/<版本>/vfr-<name>.pmtiles`，由 `scripts/build-vfr-tiles/`
 * 生成、经 `deploy/tiles-loader.yaml` 灌进卷里。版本写在地址里，所以每块瓦片都
 * 是不可变的，长缓存（`immutable`）。
 *
 * 状态码：
 * - 200：有这块。
 * - 404：文件里没有这块（海面、范围外、超出这一份的最大缩放）。MapLibre 把瓦片的
 *   404 当成没有数据。不回 204：空响应会被解成 1×1 的图，对 raster-dem 是一块错的
 *   高程。
 * - 503：文件不在。不缓存；地图收到 `error` 事件，挂失败提示。
 */
import { open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { PMTiles, TileType, type RangeResponse, type Source } from "pmtiles";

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

/**
 * Node 的文件句柄当 PMTiles 的 `Source`。库自带的 `FileSource` 是浏览器的 File
 * API。句柄第一次读时才开，开失败就忘掉，下次重开（文件可能刚灌进去）。
 */
export class NodeFileSource implements Source {
  private handle: Promise<FileHandle> | null = null;
  /** 关过之后不再开：被丢弃的归档上还在跑的请求不能再开出一个没人关的句柄。 */
  private closed = false;

  constructor(private readonly path: string) {}

  getKey(): string {
    return this.path;
  }

  private file(): Promise<FileHandle> {
    if (this.closed) {
      return Promise.reject(new Error(`archive closed: ${this.path}`));
    }
    this.handle ??= open(this.path, "r").catch((error: unknown) => {
      this.handle = null;
      throw error;
    });
    return this.handle;
  }

  /** 关掉打开过的句柄并忘掉它；没开过就什么都不做。线上归档常开，出错丢弃时才关。 */
  async close(): Promise<void> {
    this.closed = true;
    const handle = this.handle;
    this.handle = null;
    if (handle) await (await handle).close();
  }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const fh = await this.file();
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, offset);
    return {
      data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + bytesRead),
    };
  }
}

export interface ArchiveEntry {
  pmtiles: PMTiles;
  source: NodeFileSource;
}

/** 打开过的归档，按路径复用：头和目录 PMTiles 自己缓存着。 */
const archives = new Map<string, ArchiveEntry>();

/** 这个路径的归档条目，没有就新建一份。 */
export function archiveEntry(path: string): ArchiveEntry {
  let a = archives.get(path);
  if (!a) {
    const source = new NodeFileSource(path);
    a = { pmtiles: new PMTiles(source), source };
    archives.set(path, a);
  }
  return a;
}

/**
 * 丢掉出错的那份归档并关掉它的句柄。表里已换成别的条目（这次失败之前别的请求丢过、
 * 又重新打开过）就什么都不做。
 */
export async function evict(path: string, entry: ArchiveEntry): Promise<void> {
  if (archives.get(path) !== entry) return;
  archives.delete(path);
  await entry.source.close();
}

const IMMUTABLE = "public, max-age=31536000, immutable";

const CONTENT_TYPE: Partial<Record<TileType, string>> = {
  [TileType.Mvt]: "application/x-protobuf",
  [TileType.Png]: "image/png",
};

export async function tileResponse(
  req: TileRequest,
  dir: string,
): Promise<Response> {
  const path = join(dir, req.version, `vfr-${req.name}.pmtiles`);
  const entry = archiveEntry(path);
  try {
    const header = await entry.pmtiles.getHeader();
    const tile = await entry.pmtiles.getZxy(req.z, req.x, req.y);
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
    // 任何错误都丢掉缓存的归档：坏的或灌了一半的文件换好之后，下次请求重新打开。
    await evict(path, entry);
    if ((error as { code?: unknown }).code !== "ENOENT") throw error;
    return Response.json(
      { error: "tiles_missing", message: "VFR 瓦片文件不在。" },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
}
