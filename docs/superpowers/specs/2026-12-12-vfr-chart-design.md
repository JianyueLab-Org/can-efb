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
  - 地面底图打开。地面底图的源和层始终在样式里，HIGH / LOW 时图层 `visibility: none`，瓦片一块都不取。

## 2. 地面数据（离线生成）

脚本 `scripts/build-vfr-tiles/`，经 `nix shell` 跑 osmium、GDAL、pmtiles CLI 和 JDK 25（planetiler 0.11.2 不认 Java 21）；planetiler 不在 nixpkgs 里，用按哈希钉死的发布版 jar（`nix store prefetch-file`）。系统上不装任何东西；中间文件放仓库的 `.temp/`。

- 范围：55–180E / 20S–70N。与 `scripts/build-basemap.mjs` 的裁剪框一致。
- `vfr-ground.pmtiles`（矢量，z0–11，planetiler + Geofabrik 的 asia、russia、australia-oceania 合并抽取；海面来自 osmdata 的 water polygons）。层：
  - `water`（海、湖、河面）、`waterway`（河流线）
  - `landcover`（森林、城区）
  - `road`（motorway、trunk、primary）、`rail`
  - `place`（city、town；`name`、`name:en`）
  - `aeroway`（机场面）、`power`（输电线）
- `vfr-dem.pmtiles`（栅格，z0–9，terrarium 编码 PNG；Copernicus GLO-90 → GDAL 重投影 → 逐块编码）。terrarium 要无损，所以不用 webp；z9 以上由 MapLibre 放大。全是海的块不写。
- 输出 `manifest.json`：版本号（构建日期）、每个文件的大小、缩放范围、边界、来源和许可。
- 预计合计 1–3 GB，以实测为准。

## 3. 服务

- Cloudflare Worker `can-efb-tiles`（`workers/tiles/`），路由 `efb.ceruleanavi.net/tiles/*`，地址 `/tiles/<set>/z/x/y`，`set` 形如 `ground@20261212` / `dem@20261212`。请求不到 app 的 Pod。
  - 用 `pmtiles` 库读 R2 桶 `can-efb-tiles`（绑定 `TILES`）里的 `<版本>/vfr-<name>.pmtiles`，`Source` 是按范围读 R2 对象（`get(key, { range })`），`PMTiles` 实例按对象键在 isolate 里复用，读出错就丢掉。
  - `name` 只认 `ground`、`dem`，版本是八位数字，`z` 0–11，`x`/`y` 在 `0..2^z-1` 内；否则 400。
  - 有瓦片回 200，`Cache-Control: public, max-age=31536000, immutable`，矢量带 `Content-Type: application/x-protobuf`，栅格 `image/png`。
  - 文件里没有这块回 404，同样长缓存。MapLibre 把瓦片的 404 当成没有数据；204 的空响应会被解成 1×1 的图，对 raster-dem 是错的高程。
  - 对象不存在回 503，`Cache-Control: no-store`：地图收到 `error` 事件，挂失败提示。
  - 缓存：Worker 在 Cloudflare 缓存之前运行，不需要 Cache Rule。它按请求 URL 查 Cache API（`caches.default`），命中直接回；200 和 404 放进去。Free 套餐下每个瓦片请求（命中缓存的也算）都计一次 Worker 调用，每天 10 万次封顶。
- 地图用哪个版本来自 app 的环境变量 `VFR_TILES_VERSION`，SSR 把它交给地图。Worker 不读它：桶里留着的旧版本照样能取，滚动部署期间老页面不断图。换数据 = 上传新版本目录 + 改这个变量。
- 上传：`scripts/build-vfr-tiles/upload.sh <版本>`，rclone 经 nix 走 R2 的 S3 API（凭据 `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` 只在环境变量里），传进 `can-efb-tiles/<版本>/`，桶里已有这个版本就停，传完核对远端大小；再改 `VFR_TILES_VERSION`，CI 部署。
- 部署：`.github/workflows/deploy.yml` 的 `tiles` 任务，push 到 main 过了 check 就 `wrangler deploy`，仓库 secret `CLOUDFLARE_API_TOKEN`。

## 4. 地图

- 两个源 `vfr-ground`（vector）和 `vfr-dem`（raster-dem，`encoding: "terrarium"`，`maxzoom: 9`）和它们的图层写在 `buildStyle` 里，和降水层一样默认 `visibility: none`；`RouteMap` 在 VFR 时设成可见。隐藏的源 MapLibre 不取瓦片。
- 层顺序：陆地底色 → 高度着色（color-relief）→ 晕渲（hillshade）→ landcover → water / waterway → rail / road / power → aeroway → place 标注 → 现有空域、导航台、机场、计划层。
- 日 / 夜两套配色写在 `chartStyle.ts` 的 `COLORS` 里，跟主题切换（`themedProperties`）。
- 地名用地图已设的 `localIdeographFontFamily` 渲染中日韩字形；站内字形包不扩充。
- VFR 时署名追加 OpenStreetMap contributors 和 Copernicus DEM。
- 瓦片取失败（503、400 或网络）时，用 `useLayerNotice` 挂一条「地面底图没取到」（图层 id `ground`），带重试；离开 VFR 时清掉。VFR 其余部分照常。

## 5. 文档

- can-efb `AGENTS.md`：工具栏、航图选择、图层、服务路由、上传步骤各更新一节。

## 6. 验证

- 单元测试：
  - `mapPrefs`：三个值读写，旧偏好折算。
  - `enrouteChart`：VFR 的空域筛选与 LOW 一致。
  - 瓦片路由：参数校验（400）、文件缺失（503）、缓存头、空块 404。
- `bun run lint && bun run build && bun test`。
- 构建脚本输出的 manifest 核对大小、缩放和边界。
- 浏览器：ZBAA、ZSSS、RJTT 附近 z8–11，以及 z5 全区，日 / 夜主题各看一遍；HIGH / LOW 下确认没有 `/tiles/` 请求。
