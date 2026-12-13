#!/usr/bin/env bash
# 把一份 VFR 地面瓦片传进 R2 桶 can-efb-tiles：
#
#   R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… scripts/build-vfr-tiles/upload.sh <YYYYMMDD>
#
# 传的是 .temp/vfr-tiles/<版本>/ 下的 vfr-ground.pmtiles、vfr-dem.pmtiles、manifest.json，
# 到 can-efb-tiles/<版本>/。桶里已有这个版本目录就停：版本写在瓦片地址里、边缘长缓存，
# 同一版本不能换内容。传完逐个核对远端大小和本地一致。
#
# 凭据只从环境变量读（R2 的 S3 API 令牌，对这个桶读写），rclone 的远端也只经环境变量配置，
# 什么都不写到盘上。rclone 经 nix 取。
#
# 传完：改 deploy/k8s.yaml 的 VFR_TILES_VERSION，推到 main，CI 部署。
set -euo pipefail

if [ -z "${IN_VFR_UPLOAD_SHELL:-}" ]; then
  export IN_VFR_UPLOAD_SHELL=1
  exec nix shell nixpkgs#rclone nixpkgs#jq nixpkgs#coreutils -c bash "$0" "$@"
fi

cd "$(dirname "$0")/../.."

VERSION=${1:-}
if [[ ! "$VERSION" =~ ^[0-9]{8}$ ]]; then
  echo "用法：$0 <YYYYMMDD>" >&2
  exit 2
fi
: "${R2_ACCESS_KEY_ID:?需要环境变量 R2_ACCESS_KEY_ID}"
: "${R2_SECRET_ACCESS_KEY:?需要环境变量 R2_SECRET_ACCESS_KEY}"

SRC=.temp/vfr-tiles/$VERSION
FILES=(vfr-ground.pmtiles vfr-dem.pmtiles manifest.json)
for f in "${FILES[@]}"; do
  [ -f "$SRC/$f" ] || { echo "缺 $SRC/$f" >&2; exit 1; }
done

# rclone 的远端 r2: 全由环境变量定义，不读也不写配置文件。
export RCLONE_CONFIG=/dev/null
export RCLONE_CONFIG_R2_TYPE=s3
export RCLONE_CONFIG_R2_PROVIDER=Cloudflare
# 上传用的 token 只有这个桶的对象权限，不能建桶；不让 rclone 先去建。
export RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
export RCLONE_CONFIG_R2_ENDPOINT=https://1344283b90644ea93270ebf020c5c3d6.r2.cloudflarestorage.com
export RCLONE_CONFIG_R2_ACCESS_KEY_ID=$R2_ACCESS_KEY_ID
export RCLONE_CONFIG_R2_SECRET_ACCESS_KEY=$R2_SECRET_ACCESS_KEY
# 令牌只对这个桶有权限，没法列桶或建桶；别让 rclone 去试。
export RCLONE_S3_NO_CHECK_BUCKET=true

DEST=r2:can-efb-tiles/$VERSION

existing=$(rclone lsf "$DEST/")
if [ -n "$existing" ]; then
  echo "can-efb-tiles/$VERSION/ 已存在，停：" >&2
  echo "$existing" >&2
  exit 1
fi

# manifest.json 最后传：它在，就说明两份归档都传完了。
for f in "${FILES[@]}"; do
  echo "上传 $f"
  rclone copyto --progress "$SRC/$f" "$DEST/$f"
done

remote=$(rclone lsjson "$DEST/")
bad=0
for f in "${FILES[@]}"; do
  local_size=$(stat -c %s "$SRC/$f")
  remote_size=$(jq -r --arg n "$f" '.[] | select(.Name == $n) | .Size' <<<"$remote")
  if [ "$local_size" = "$remote_size" ]; then
    echo "核对 ${f}：${local_size} 字节，一致"
  else
    echo "核对 ${f}：本地 ${local_size}，远端 ${remote_size:-（不在）}，不一致" >&2
    bad=1
  fi
done
[ "$bad" = 0 ] || exit 1

echo "完成：can-efb-tiles/${VERSION}/。下一步改 deploy/k8s.yaml 的 VFR_TILES_VERSION=${VERSION}。"
