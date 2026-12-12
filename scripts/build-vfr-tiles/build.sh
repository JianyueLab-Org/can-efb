#!/usr/bin/env bash
# VFR 地面瓦片：vfr-ground.pmtiles（OSM）+ vfr-dem.pmtiles（Copernicus GLO-90）+ manifest.json。
#
# 用法（在 can-efb 根目录）：
#   scripts/build-vfr-tiles/build.sh            全范围 55–180E / 20S–70N（下载约 20 GB，跑数小时）
#   scripts/build-vfr-tiles/build.sh --sample   只做台湾，几分钟，用来核对样式和流程
#
# 产物在 .temp/vfr-tiles/<YYYYMMDD>/，下载和中间文件在 .temp/vfr-build/（可重复使用）。
# 所有工具经 nix 取，系统上不装任何东西。上传步骤见 deploy/tiles-loader.yaml。
set -euo pipefail

if [ -z "${IN_VFR_SHELL:-}" ]; then
  export IN_VFR_SHELL=1
  exec nix shell nixpkgs#jdk25_headless nixpkgs#osmium-tool nixpkgs#pmtiles \
    nixpkgs#jq nixpkgs#curl nixpkgs#coreutils -c bash "$0" "$@"
fi

cd "$(dirname "$0")/../.."
HERE=scripts/build-vfr-tiles
VERSION=$(date +%Y%m%d)
WORK=.temp/vfr-build
OUT=.temp/vfr-tiles/$VERSION
mkdir -p "$WORK" "$OUT"

if [ "${1:-}" = "--sample" ]; then
  AREAS=(asia/taiwan)
  WEST=119 SOUTH=21 EAST=123 NORTH=26
else
  AREAS=(asia russia australia-oceania)
  WEST=55 SOUTH=-20 EAST=180 NORTH=70
fi

PLANETILER_URL=https://github.com/onthegomap/planetiler/releases/download/v0.11.2/planetiler.jar
PLANETILER_HASH=sha256-75ctfORojBgv4FOZ2+vId8sj6jhGf5FFT2HJ2V+zIkg=
JAR=$(nix store prefetch-file --json --expected-hash "$PLANETILER_HASH" "$PLANETILER_URL" | jq -r .storePath)

# 下到 .part 再改名：中断的下载可续传，也不会被下次当成完整文件跳过。
fetch() {
  [ -s "$1" ] && return
  curl -fL --retry 3 -C - -o "$1.part" "$2"
  mv "$1.part" "$1"
}

# ---- 地面：OSM 抽取合并，海面多边形，planetiler
PBFS=()
for area in "${AREAS[@]}"; do
  f="$WORK/$(basename "$area")-latest.osm.pbf"
  fetch "$f" "https://download.geofabrik.de/$area-latest.osm.pbf"
  PBFS+=("$f")
done
osmium merge --overwrite -o "$WORK/region.osm.pbf" "${PBFS[@]}"

OCEAN="$WORK/water-polygons-split-3857.zip"
fetch "$OCEAN" https://osmdata.openstreetmap.de/download/water-polygons-split-3857.zip

java "-Xmx${PLANETILER_XMX:-8g}" -jar "$JAR" generate-custom \
  --schema="$HERE/ground.yml" \
  --osm_path="$WORK/region.osm.pbf" \
  --ocean_path="$OCEAN" \
  --bounds="$WEST,$SOUTH,$EAST,$NORTH" \
  --maxzoom=11 \
  --storage=mmap \
  --tmpdir="$WORK/planetiler-tmp" \
  --output="$OUT/vfr-ground.pmtiles" \
  --force

# ---- 地形：GLO-90 → terrarium PNG → MBTiles → PMTiles
PYENV='(builtins.getFlake "nixpkgs").legacyPackages.${builtins.currentSystem}.python3.withPackages (p: [p.gdal p.numpy])'
nix shell --impure --expr "$PYENV" -c python3 "$HERE/dem.py" \
  "$WORK" "$WEST" "$SOUTH" "$EAST" "$NORTH" "$WORK/dem.mbtiles"
pmtiles convert --force "$WORK/dem.mbtiles" "$OUT/vfr-dem.pmtiles"

# ---- manifest
size() { stat -c %s "$1"; }
jq -n \
  --arg version "$VERSION" \
  --argjson bounds "[$WEST,$SOUTH,$EAST,$NORTH]" \
  --argjson ground "$(size "$OUT/vfr-ground.pmtiles")" \
  --argjson dem "$(size "$OUT/vfr-dem.pmtiles")" \
  '{
    version: $version,
    files: {
      ground: { file: "vfr-ground.pmtiles", bytes: $ground, minzoom: 0, maxzoom: 11, bounds: $bounds,
                source: "OpenStreetMap (Geofabrik extracts, osmdata water polygons)", license: "ODbL" },
      dem: { file: "vfr-dem.pmtiles", bytes: $dem, minzoom: 0, maxzoom: 9, bounds: $bounds,
             encoding: "terrarium", source: "Copernicus DEM GLO-90",
             license: "Copernicus DEM licence (DLR e.V., Airbus)" }
    }
  }' > "$OUT/manifest.json"

pmtiles show "$OUT/vfr-ground.pmtiles" | head -20
pmtiles show "$OUT/vfr-dem.pmtiles" | head -20
cat "$OUT/manifest.json"
echo "done: $OUT"
