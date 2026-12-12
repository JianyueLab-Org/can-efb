import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleTile, type TileBucket, type TileCache } from "./tiles";

const FIXTURE = readFileSync(
  join(import.meta.dir, "../testdata/20261212/vfr-dem.pmtiles"),
);
const IMMUTABLE = "public, max-age=31536000, immutable";
const BASE = "https://efb.ceruleanavi.net/tiles";

/** 假 R2：键到字节，范围读超出文件尾就短。 */
function fakeBucket(objects: Record<string, Uint8Array>) {
  const reads: string[] = [];
  const bucket: TileBucket = {
    async get(key, { range }) {
      reads.push(key);
      const bytes = objects[key];
      if (!bytes) return null;
      const slice = bytes.slice(range.offset, range.offset + range.length);
      return { arrayBuffer: async () => slice.buffer };
    },
  };
  return { bucket, reads, objects };
}

function fakeCache() {
  const store = new Map<string, Response>();
  const cache: TileCache = {
    async match(req) {
      return store.get(req.url)?.clone();
    },
    async put(req, res) {
      store.set(req.url, res);
    },
  };
  return { cache, store };
}

async function run(
  path: string,
  bucket: TileBucket,
  cache: TileCache = fakeCache().cache,
) {
  const pending: Promise<unknown>[] = [];
  const res = await handleTile(new Request(BASE + path), bucket, cache, (p) =>
    pending.push(p),
  );
  await Promise.all(pending);
  return res;
}

describe("handleTile", () => {
  const dem = { "20261212/vfr-dem.pmtiles": new Uint8Array(FIXTURE) };

  test("有这块：200、PNG、长缓存", async () => {
    const res = await run("/dem@20261212/1/1/0", fakeBucket(dem).bucket);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe(IMMUTABLE);
    expect(await res.text()).toBe("tile-1-1-0");
  });

  test("文件里没有这块：404，同样长缓存", async () => {
    const res = await run("/dem@20261212/1/0/0", fakeBucket(dem).bucket);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe(IMMUTABLE);
  });

  test("对象不在：503，不缓存，不进 Cache API", async () => {
    const { cache, store } = fakeCache();
    const res = await run("/dem@19990101/1/1/0", fakeBucket(dem).bucket, cache);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(((await res.json()) as { error: string }).error).toBe(
      "tiles_missing",
    );
    expect(store.size).toBe(0);
  });

  test("地址不合法：400", async () => {
    const res = await run("/water@20261212/1/1/0", fakeBucket(dem).bucket);
    expect(res.status).toBe(400);
  });

  test("200 进 Cache API，第二次不读 R2", async () => {
    const { bucket, reads } = fakeBucket(dem);
    const { cache } = fakeCache();
    await run("/dem@20261212/1/1/0", bucket, cache);
    const before = reads.length;
    const res = await run("/dem@20261212/1/1/0", bucket, cache);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("tile-1-1-0");
    expect(reads.length).toBe(before);
  });

  test("只差查询串的两个请求共用一个缓存条目", async () => {
    const { bucket, reads } = fakeBucket(dem);
    const { cache, store } = fakeCache();
    await run("/dem@20261212/1/1/0?a=1", bucket, cache);
    const before = reads.length;
    const res = await run("/dem@20261212/1/1/0?b=2", bucket, cache);
    expect(res.status).toBe(200);
    expect(reads.length).toBe(before);
    expect([...store.keys()]).toEqual([`${BASE}/dem@20261212/1/1/0`]);
  });

  test("对象先不在、上传之后同一请求回 200", async () => {
    const objects: Record<string, Uint8Array> = {};
    const { bucket } = fakeBucket(objects);
    const first = await run("/dem@20261213/1/1/0", bucket);
    expect(first.status).toBe(503);
    objects["20261213/vfr-dem.pmtiles"] = new Uint8Array(FIXTURE);
    const second = await run("/dem@20261213/1/1/0", bucket);
    expect(second.status).toBe(200);
  });
});
