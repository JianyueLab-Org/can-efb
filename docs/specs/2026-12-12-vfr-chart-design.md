# VFR 航图设计

## 目标

地图在 HIGH / LOW IFR 之外加第三张航图 VFR：低空、地形优先，底下是自建的地面底图（水系、道路、城镇、地形晕渲）。

不在范围内：can-db 新数据（VFR 报告点、VFR 航线、空域分类）、3D 真实地形、机场航图列表。

## 1. 航图模型

- `lib/ifrChart.ts` 改名 `lib/enrouteChart.ts`；`IfrChart` 改名 `EnrouteChart = "high" | "low" | "vfr"`，`isIfrChart` 改名 `isEnrouteChart`。所有调用方一次迁完，不留别名。
- 偏好 `chart` 接受三个值，默认仍是 `low`。旧值 `high` / `low` 原样读；旧的 `airway` 折算规则不变。
- 工具栏第一颗按钮改成三选一 HIGH / LOW / VFR（`role="radiogroup"`，方向键切换）。手机和窄可见区规则照旧：只剩短名，全名在 `aria-label`。
- VFR 时：
  - 航路和航路点不取、不画；航路块缓存只有 `high`、`low` 两份。
  - 导航台、机场、区域、进近照常。
  - 禁区一族按 `lower < IFR_SPLIT_M`（6000 m）筛，和 LOW 同一组。
  - MORA 默认关；成员在图层菜单里打开的照常画。
  - 地面底图打开。HIGH / LOW 时地面底图的源和层都不加，瓦片一块都不取。

## 2. 地面数据（离线生成）

脚本 `scripts/build-vfr-tiles/`，经 `nix run` / `nix shell` 跑 planetiler、GDAL 和 pmtiles CLI，系统上不装任何东西；中间文件放仓库的 `.temp/`。

- 范围：55–180E / 20S–70N，z0–11。与 `scripts/build-basemap.mjs` 的裁剪框一致。
- `vfr-ground.pmtiles`（矢量，planetiler + OSM 区域抽取）。层：
  - `water`（海、湖、河面）、`waterway`（河流线）
  - `landcover`（森林、城区）
  - `road`（motorway、trunk、primary）、`rail`
  - `place`（city、town；`name`、`name:en`）
  - `aeroway`（机场面）、`power`（输电线）
- `vfr-dem.pmtiles`（栅格，terrarium 编码，Copernicus GLO-90 → `gdal` 重投影切片 → webp）。
- 输出 `manifest.json`：每个文件的版本号（构建日期）、大小、缩放范围、边界、来源和许可。
- 预计合计 1–3 GB，以实测为准。

## 3. 服务

- 路由 `src/pages/tiles/[set]/[z]/[x]/[y].ts`，`set` 形如 `ground@20261212` / `dem@20261212`。
  - 用 `pmtiles` 库的文件源读 `/data/tiles/<name>.pmtiles`，进程内复用打开的句柄。
  - `name` 只认 manifest 里的两个；版本不符回 404。`z` 0–11，`x`/`y` 在 `0..2^z-1` 内，否则 400。
  - 有瓦片回 200，`Cache-Control: public, max-age=31536000, immutable`，矢量带 `Content-Type: application/x-protobuf`，栅格 `image/webp`。
  - 文件里没有这块回 204（空海面），同样长缓存。
  - 文件不存在回 404，`Cache-Control: no-store`。
- `/tiles/` 加进 `isUnguarded()`：公开数据，不问会话，可由 Cloudflare 边缘缓存。
- 版本号来自环境变量 `VFR_TILES_VERSION`，SSR 把它交给地图；换数据 = 上传新文件 + 改这个变量。
- `deploy/k8s.yaml`：Longhorn RWX PVC `can-efb-tiles`，两个副本都以 `readOnly` 挂到 `/data/tiles`。
- 上传：AGENTS.md 写一段步骤 —— 临时 uploader Pod 读写挂载同一 PVC，`kubectl cp` 进去，删 Pod，改 `VFR_TILES_VERSION`，CI 部署。

## 4. 地图

- `RouteMap` 在 VFR 时加两个源：`vfr-ground`（vector）和 `vfr-dem`（raster-dem，`encoding: "terrarium"`）；离开 VFR 时移除。
- 层顺序：陆地底色 → 高度着色（color-relief）→ 晕渲（hillshade）→ landcover → water / waterway → rail / road / power → aeroway → place 标注 → 现有空域、导航台、机场、计划层。
- 日 / 夜两套配色，取自 can-ui 的令牌，跟主题切换。
- 地名用 `localIdeographFontFamily` 渲染中日韩字形；站内字形包不扩充。
- 署名追加 OpenStreetMap contributors 和 Copernicus DEM。
- 瓦片取失败（404 或网络）时，用 `useLayerNotice` 挂一条「地面底图没取到」，带重试；VFR 其余部分照常。

## 5. 文档

- can-efb `AGENTS.md`：工具栏、航图选择、图层、服务路由、上传步骤各更新一节。

## 6. 验证

- 单元测试：
  - `mapPrefs`：三个值读写，旧偏好折算。
  - `enrouteChart`：VFR 的空域筛选与 LOW 一致。
  - 瓦片路由：参数校验（400）、未知集合和版本（404）、缓存头、空块 204。
- `bun run lint && bun run build && bun test`。
- 构建脚本输出的 manifest 核对大小、缩放和边界。
- 浏览器：ZBAA、ZSSS、RJTT 附近 z8–11，以及 z5 全区，日 / 夜主题各看一遍；HIGH / LOW 下确认没有 `/tiles/` 请求。
