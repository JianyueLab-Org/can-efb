import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { vfrTilesDir, vfrTilesVersion } from "@/lib/config";
import {
  archiveEntry,
  evict,
  NodeFileSource,
  parseTileRequest,
  tileResponse,
  type TileRequest,
} from "@/server/tiles";

const FIXTURE_DIR = join(import.meta.dir, "testdata/tiles");
const IMMUTABLE = "public, max-age=31536000, immutable";
const dem = (z: number, x: number, y: number, version = "20261212") =>
  ({ name: "dem", version, z, x, y }) as TileRequest;

describe("parseTileRequest", () => {
  test("认 ground / dem 加八位版本号", () => {
    expect(parseTileRequest("ground@20261212", "11", "2047", "0")).toEqual({
      name: "ground",
      version: "20261212",
      z: 11,
      x: 2047,
      y: 0,
    });
    expect(parseTileRequest("dem@20261212", "0", "0", "0")?.name).toBe("dem");
  });

  test("集合、版本、缩放、坐标不合法都回 null", () => {
    expect(parseTileRequest("water@20261212", "1", "0", "0")).toBeNull();
    expect(parseTileRequest("ground@2026", "1", "0", "0")).toBeNull();
    expect(parseTileRequest("ground@", "1", "0", "0")).toBeNull();
    expect(parseTileRequest("ground@20261212", "12", "0", "0")).toBeNull();
    expect(parseTileRequest("ground@20261212", "1", "2", "0")).toBeNull();
    expect(parseTileRequest("ground@20261212", "1", "0", "-1")).toBeNull();
    expect(parseTileRequest("ground@20261212", "1", "0x1", "0")).toBeNull();
    expect(parseTileRequest(undefined, "1", "0", "0")).toBeNull();
  });

  test("坐标不收前导零，单个 0 照收", () => {
    expect(parseTileRequest("ground@20261212", "01", "0", "0")).toBeNull();
    expect(parseTileRequest("ground@20261212", "0", "0", "0")).not.toBeNull();
  });
});

describe("NodeFileSource", () => {
  const dir = join(import.meta.dir, "../../.temp/node-file-source");
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("按偏移和长度读，读到文件尾就短", async () => {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "bytes.bin");
    writeFileSync(path, Buffer.from("0123456789"));
    const source = new NodeFileSource(path);
    try {
      const mid = await source.getBytes(3, 4);
      expect(Buffer.from(mid.data).toString()).toBe("3456");
      const tail = await source.getBytes(8, 10);
      expect(Buffer.from(tail.data).toString()).toBe("89");
    } finally {
      await source.close();
    }
  });

  test("关掉之后不再开新句柄，读直接失败", async () => {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "bytes.bin");
    writeFileSync(path, Buffer.from("0123456789"));
    const source = new NodeFileSource(path);
    await source.getBytes(0, 1);
    await source.close();
    await expect(source.getBytes(0, 1)).rejects.toThrow();
  });
});

describe("tileResponse", () => {
  test("有这块：200、PNG、长缓存", async () => {
    const res = await tileResponse(dem(1, 1, 0), FIXTURE_DIR);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe(IMMUTABLE);
    expect(await res.text()).toBe("tile-1-1-0");
  });

  test("文件里没有这块：404，同样长缓存", async () => {
    const res = await tileResponse(dem(1, 0, 0), FIXTURE_DIR);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe(IMMUTABLE);
  });

  test("文件不在：503，不缓存", async () => {
    const res = await tileResponse(dem(1, 1, 0, "19990101"), FIXTURE_DIR);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  test("坏归档换成好的之后，同一请求回 200", async () => {
    const dir = join(import.meta.dir, "../../.temp/tiles-corrupt");
    const file = join(dir, "20261212/vfr-dem.pmtiles");
    try {
      mkdirSync(join(dir, "20261212"), { recursive: true });
      writeFileSync(file, Buffer.alloc(256, 0x5a));
      await expect(tileResponse(dem(1, 1, 0), dir)).rejects.toThrow();
      copyFileSync(join(FIXTURE_DIR, "20261212/vfr-dem.pmtiles"), file);
      const res = await tileResponse(dem(1, 1, 0), dir);
      expect(res.status).toBe(200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("先前的失败不丢掉之后为同一路径打开的好归档", async () => {
    const path = join(FIXTURE_DIR, "20261212/vfr-dem.pmtiles");
    const stale = archiveEntry(path);
    await evict(path, stale);
    const fresh = archiveEntry(path);
    expect(fresh).not.toBe(stale);
    // 旧条目上那次请求的失败晚到：不该丢掉新条目。
    await evict(path, stale);
    expect(archiveEntry(path)).toBe(fresh);
    const res = await tileResponse(dem(1, 1, 0), FIXTURE_DIR);
    expect(res.status).toBe(200);
  });
});

describe("VFR 瓦片的配置", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  test("目录默认 /data/tiles，版本默认空串", () => {
    delete process.env.VFR_TILES_DIR;
    delete process.env.VFR_TILES_VERSION;
    expect(vfrTilesDir()).toBe("/data/tiles");
    expect(vfrTilesVersion()).toBe("");
  });

  test("环境变量覆盖，目录去掉结尾斜杠", () => {
    process.env.VFR_TILES_DIR = "/srv/tiles/";
    process.env.VFR_TILES_VERSION = " 20261212 ";
    expect(vfrTilesDir()).toBe("/srv/tiles");
    expect(vfrTilesVersion()).toBe("20261212");
  });
});
