"""VFR 航图的地形瓦片：Copernicus GLO-90 → terrarium 编码 PNG → MBTiles。

build.sh 在带 GDAL 和 numpy 的 nix shell 里调用：
    python3 dem.py <work-dir> <west> <south> <east> <north> <out.mbtiles>

步骤：按范围挑出 GLO-90 的 1° 块下载到 <work-dir>/dem/，拼成 VRT，重投影成
EPSG:3857、z9 分辨率、和 z9 瓦片网格对齐的 GeoTIFF，建平均值金字塔（在高程上做，
不在编码后的 RGB 上做），再逐块编码写进 MBTiles。全是海（没有数据或都 ≤ 0）的块
不写，瓦片路由对它回 404。
"""

import math
import shutil
import sqlite3
import sys
import time
import urllib.request
from pathlib import Path

import numpy as np
from osgeo import gdal

gdal.UseExceptions()

BUCKET = "https://copernicus-dem-90m.s3.amazonaws.com"
MAX_ZOOM = 9
TILE = 256
EARTH = 2 * math.pi * 6378137
NODATA = -32768.0
# 连接和每次读都最多等这么久（秒）；超时、断线按次数重试，间隔递增。
TIMEOUT = 60
ATTEMPTS = 5


def fetch(url, dest):
    """把 url 写进 dest。超时、断线、提前断开、HTTP 错误都是 OSError，最多试 ATTEMPTS 次。"""
    for attempt in range(1, ATTEMPTS + 1):
        try:
            with urllib.request.urlopen(url, timeout=TIMEOUT) as resp, open(dest, "wb") as f:
                shutil.copyfileobj(resp, f, 1 << 20)
                expected = resp.headers.get("Content-Length")
                if expected is not None and f.tell() != int(expected):
                    raise ConnectionError(f"got {f.tell()} of {expected} bytes")
            return
        except OSError as e:
            if attempt == ATTEMPTS:
                raise
            print(f"  retry {attempt}/{ATTEMPTS - 1} {url}: {e}", flush=True)
            time.sleep(5 * attempt)


def tile_bounds(z, x0, y0, x1, y1):
    """z 级 (x0, y0)–(x1, y1) 这一片瓦片的 EPSG:3857 范围。"""
    size = EARTH / 2**z
    west = -EARTH / 2 + x0 * size
    east = -EARTH / 2 + (x1 + 1) * size
    north = EARTH / 2 - y0 * size
    south = EARTH / 2 - (y1 + 1) * size
    return west, south, east, north


def lonlat_to_tile(lon, lat, z):
    n = 2**z
    x = int((lon + 180) / 360 * n)
    lat_r = math.radians(max(min(lat, 85.0511), -85.0511))
    y = int((1 - math.asinh(math.tan(lat_r)) / math.pi) / 2 * n)
    return min(max(x, 0), n - 1), min(max(y, 0), n - 1)


def glo90_names(work, west, south, east, north):
    listing = work / "tileList.txt"
    fetch(f"{BUCKET}/tileList.txt", listing)
    names = listing.read_text().split()
    picked = []
    for name in names:
        # Copernicus_DSM_COG_30_N31_00_E121_00_DEM：左下角纬度、经度。
        parts = name.split("_")
        lat = int(parts[4][1:]) * (1 if parts[4][0] == "N" else -1)
        lon = int(parts[6][1:]) * (1 if parts[6][0] == "E" else -1)
        if west <= lon < east and south <= lat < north:
            picked.append(name)
    return picked


def download(work, names):
    out = work / "dem"
    out.mkdir(parents=True, exist_ok=True)
    paths = []
    for i, name in enumerate(names):
        path = out / f"{name}.tif"
        if not path.exists() or path.stat().st_size == 0:
            print(f"[{i + 1}/{len(names)}] {name}", flush=True)
            # 先写 .part 再改名：中断的运行不会留下被下次跳过的截断文件。
            part = path.with_name(path.name + ".part")
            fetch(f"{BUCKET}/{name}/{name}.tif", part)
            part.rename(path)
        paths.append(str(path))
    return paths


def terrarium(elev):
    v = elev + 32768.0
    r = np.floor(v / 256)
    g = np.floor(v) - r * 256
    b = np.floor((v - np.floor(v)) * 256)
    return np.stack([r, g, b]).clip(0, 255).astype(np.uint8)


def png_bytes(rgb):
    mem = gdal.GetDriverByName("MEM").Create("", TILE, TILE, 3, gdal.GDT_Byte)
    for i in range(3):
        mem.GetRasterBand(i + 1).WriteArray(rgb[i])
    gdal.GetDriverByName("PNG").CreateCopy("/vsimem/tile.png", mem)
    f = gdal.VSIFOpenL("/vsimem/tile.png", "rb")
    gdal.VSIFSeekL(f, 0, 2)
    size = gdal.VSIFTellL(f)
    gdal.VSIFSeekL(f, 0, 0)
    data = gdal.VSIFReadL(1, size, f)
    gdal.VSIFCloseL(f)
    gdal.Unlink("/vsimem/tile.png")
    return data


def main():
    work = Path(sys.argv[1])
    west, south, east, north = map(float, sys.argv[2:6])
    out = Path(sys.argv[6])

    work.mkdir(parents=True, exist_ok=True)
    paths = download(work, glo90_names(work, west, south, east, north))
    vrt = str(work / "dem.vrt")
    gdal.BuildVRT(vrt, paths)

    # z9 网格上覆盖范围的那一片；GeoTIFF 和它对齐，每块瓦片正好是整数像素窗口。
    x0, y0 = lonlat_to_tile(west, north, MAX_ZOOM)
    x1, y1 = lonlat_to_tile(east - 1e-9, south + 1e-9, MAX_ZOOM)
    merc = str(work / "dem-3857.tif")
    res = EARTH / (TILE * 2**MAX_ZOOM)
    gdal.Warp(
        merc,
        vrt,
        dstSRS="EPSG:3857",
        outputBounds=tile_bounds(MAX_ZOOM, x0, y0, x1, y1),
        xRes=res,
        yRes=res,
        resampleAlg="bilinear",
        dstNodata=NODATA,
        multithread=True,
        creationOptions=["TILED=YES", "COMPRESS=DEFLATE", "BIGTIFF=YES"],
    )
    ds = gdal.Open(merc, gdal.GA_Update)
    ds.BuildOverviews("AVERAGE", [2**i for i in range(1, MAX_ZOOM + 1)])
    ds = None
    ds = gdal.Open(merc)
    band = ds.GetRasterBand(1)
    width, height = ds.RasterXSize, ds.RasterYSize

    if out.exists():
        out.unlink()
    db = sqlite3.connect(out)
    db.executescript(
        """
        create table metadata (name text, value text);
        create table tiles (zoom_level integer, tile_column integer,
                            tile_row integer, tile_data blob);
        create unique index tile_index on tiles (zoom_level, tile_column, tile_row);
        """
    )
    meta = {
        "name": "vfr-dem",
        "format": "png",
        "type": "baselayer",
        "minzoom": "0",
        "maxzoom": str(MAX_ZOOM),
        "bounds": f"{west},{south},{east},{north}",
        # 不写的话 pmtiles convert 会算出一个错的中心点。
        "center": f"{(west + east) / 2},{(south + north) / 2},{MAX_ZOOM // 2}",
        "attribution": "Copernicus DEM GLO-90 © DLR e.V., © Airbus",
        "encoding": "terrarium",
    }
    db.executemany("insert into metadata values (?, ?)", meta.items())

    written = 0
    for z in range(MAX_ZOOM + 1):
        f = 2 ** (MAX_ZOOM - z)
        zx0, zy0 = x0 // f, y0 // f
        zx1, zy1 = x1 // f, y1 // f
        for ty in range(zy0, zy1 + 1):
            for tx in range(zx0, zx1 + 1):
                # 这块瓦片在 z9 像素网格里的窗口，和栅格求交，交不上的地方补 nodata。
                px0 = tx * f * TILE - x0 * TILE
                py0 = ty * f * TILE - y0 * TILE
                span = f * TILE
                cx0, cy0 = max(px0, 0), max(py0, 0)
                cx1, cy1 = min(px0 + span, width), min(py0 + span, height)
                if cx1 <= cx0 or cy1 <= cy0:
                    continue
                ox = (cx0 - px0) * TILE // span
                oy = (cy0 - py0) * TILE // span
                bw = max((cx1 - cx0) * TILE // span, 1)
                bh = max((cy1 - cy0) * TILE // span, 1)
                part = band.ReadAsArray(
                    cx0, cy0, cx1 - cx0, cy1 - cy0, buf_xsize=bw, buf_ysize=bh
                ).astype(np.float64)
                elev = np.full((TILE, TILE), NODATA)
                elev[oy : oy + bh, ox : ox + bw] = part
                land = (elev != NODATA) & (elev > 0)
                if not land.any():
                    continue
                elev[elev == NODATA] = 0.0
                row = 2**z - 1 - ty
                db.execute(
                    "insert into tiles values (?, ?, ?, ?)",
                    (z, tx, row, png_bytes(terrarium(elev))),
                )
                written += 1
        db.commit()
        print(f"z{z}: {written} tiles so far", flush=True)
    db.execute("vacuum")
    db.close()


if __name__ == "__main__":
    main()
