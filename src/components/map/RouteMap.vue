<script setup lang="ts">
/**
 * 地图画布，MapLibre GL。
 *
 * ## 为什么换
 *
 * 这块地图要长成一张航路图：航路线、五字码航路点、导航台符号加频率、空域多边形
 * 和它们的上下限标注，全都叠在一起，标注需要碰撞检测。MapLibre 在 GPU
 * 上画矢量，标签碰撞是它的内建能力。
 *
 * ## 没有瓦片，也没有外部依赖
 *
 * style 是**手写的一个对象**，不指向任何瓦片服务：一个 background 图层当海，一个
 * GeoJSON source 画陆地，如此而已。所以底图里不存在道路、建筑和 POI —— 不是关掉
 * 了，是那些数据根本不在这张图里。数据是 Natural Earth 1:50m 陆地多边形，公有领
 * 域，在 `public/basemap/` 下。
 *
 * 陆地这一份是公有领域，本身不要求署名。但**署名是开着的**，因为情报区边界用的是
 * VATSpy 的数据，CC BY-SA 4.0 —— 许可要求那行字出现在展示它的地方。加任何一个新数
 * 据源之前先看它的许可，别默认沿用上一条的结论。
 *
 * ## 绝不服务端渲染
 *
 * 规矩：`maplibre-gl` 在模块顶层就摸
 * `window`。`MapStage` 用 `defineAsyncComponent` + `mounted` 守着它 —— 改成静态
 * import，**每一个**页面都会 500（这块地图挂在外壳上，不再只是 `/route`）。
 *
 * ## 样式在 `lib/chartStyle.ts`
 *
 * 颜色、线宽、字号、缩放门槛、图层顺序全在那一个文件里，这里只把它交给 MapLibre、
 * 灌数据、切主题。符号是 `lib/chartIcons.ts` 画的。
 *
 * ## 拆成了几块
 *
 * 纯几何在 `lib/routeGeometry.ts`，底图取数在 `map/basemap.ts`，署名在
 * `map/attribution.ts`，镜头（对焦、框选、内边距）在 `map/camera.ts`。这个文件
 * 只剩构造地图、灌 source、切主题。
 */
import { computed, onBeforeUnmount, onMounted, ref, toRaw, watch } from "vue";
import {
  Map as MapLibreMap,
  NavigationControl,
  Popup,
  ScaleControl,
  setWorkerUrl,
  type GeoJSONSource,
  type LngLatLike,
  type RasterDEMTileSource,
  type RasterTileSource,
  type VectorTileSource,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { prefersReducedMotion } from "@jianyuelab-org/can-ui/motion";
// eslint-disable-next-line import/no-unresolved -- Vite 的 worker 后缀，不是真实路径
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { FeatureCollection, GeoJsonProperties } from "geojson";
import { formatLatLon } from "@/lib/mapText";
import {
  OCEANIC_COLORS,
  oceanicPopup,
  type OceanicPopupText,
  type OceanicSystem,
} from "@/lib/oceanic";
import {
  ATC_STATION_LAYERS,
  buildStyle,
  EXTRUDE,
  EXTRUSION_LAYERS,
  themedProperties,
  VFR_LAYER_IDS,
  type Theme,
} from "@/lib/chartStyle";
import {
  VFR_DEM_SOURCE,
  VFR_GROUND_SOURCE,
  isVfrTileFailure,
  vfrTileUrl,
} from "@/lib/vfrGround";
import type { EnrouteChart } from "@/lib/enrouteChart";
import { metersPerPixel, routeProfile, trafficColumns } from "@/lib/extrude";
import { registerChartIcons } from "@/lib/chartIcons";
import { addAtcImage } from "@/components/map/atcTagImage";
import type { MapFocus } from "@/lib/mapBus";
import type { MapPadding } from "@/lib/panelLayout";
import {
  planPointsOnChart,
  pointFeatures,
  routeLines,
  routeAirports,
  type RoutePoint,
} from "@/lib/routeGeometry";
import { createBasemapLoader } from "@/components/map/basemap";
import type { MapSelection } from "@/components/map/useTrafficLayer";
import { createAttribution } from "@/components/map/attribution";
import { createCamera } from "@/components/map/camera";
import {
  isWeatherTileFailure,
  weatherErrorCode,
  weatherTileUrl,
  WEATHER_SOURCE,
  type WeatherTileOutcome,
} from "@/lib/weather";

/**
 * **告诉 MapLibre 它的 worker 在哪，否则整块地图是死的。**
 *
 * MapLibre 6 把 worker 拆成了独立文件（`maplibre-gl-worker.mjs`，它自己还 import
 * 一份 `maplibre-gl-shared.mjs`）。不指定时它会把 worker 内联成一个 blob 再
 * `new Worker(blobURL, {type:"module"})` —— 而那个 blob 里的相对 import 解析不
 * 到，worker 于是**起得来但永远不回话**。
 *
 * 后果非常难查，因为它不报错：GeoJSON source 的瓦片是在 worker 里处理的，worker
 * 不回话 → source 永远不就绪 → `map.on("load")` **永不触发** → 所有矢量图层都不
 * 画。而 `background` 图层不经过 worker，照画不误。屏幕上就是一块纯色，控制台一
 * 个字都没有。这正是上线后「右边一片蓝、什么都没有」的全部原因。
 *
 * `?worker&url` 是 Vite 的写法：它把 worker **打成一个独立文件**（把 shared 那
 * 份一起打进去，于是没有相对 import 要解析），并返回它的 URL。
 *
 * **验证方式是可见的**：修好之后构建产物 `dist/client/_astro/` 里会多出一个
 * worker 文件；修之前一个都没有。这条比任何截图都可靠。
 *
 * 放在模块顶层而不是 onMounted：它必须在**任何** Map 构造之前生效，而这个模块被
 * 异步 import，顶层就是最早的时机。
 */
setWorkerUrl(workerUrl);

/** 视野框，给外面按框取数据用。见 emitViewport。 */
export interface Viewport {
  south: number;
  west: number;
  north: number;
  east: number;
  zoom: number;
}

const emit = defineEmits<{
  viewport: [Viewport];
  /** 点中了一个席位或一架飞机，或者点在空处（null）。 */
  select: [MapSelection | null];
  /** 地图倾斜过了 `EXTRUDE.minPitch`（或回到俯视）。手势和按钮都会触发。 */
  view3d: [boolean];
  /** 一张降水瓦片的结果。见 `useWeatherLayer` 的 `noteTile`。 */
  weatherTile: [outcome: WeatherTileOutcome];
  /** 地面底图（VFR）的一张瓦片没取到。 */
  groundTile: [ok: boolean];
  /**
   * 视野西北角的读数。它画在 `MapStage` 左上那一列控件里（工具栏下面），跟着控件的
   * 高度走；绝对定位在地图上时，模式条多一行（提示、图例）就把它压在底下。
   */
  corner: [nw: string];
}>();

/**
 * 点得中的图层，上面的先认：飞机（自己那架、别人的、它们的标注），然后是管制
 * （`ATC_STATION_LAYERS`：机场标牌、点、点的标注、范围的标注、范围本身）。
 */
const PILOT_LAYERS = ["own", "traffic", "traffic-labels"];
const STATION_LAYERS: readonly string[] = ATC_STATION_LAYERS;

function selectionAt(point: { x: number; y: number }): MapSelection | null {
  if (!map) return null;
  const layers = [...PILOT_LAYERS, ...STATION_LAYERS].filter((id) =>
    map!.getLayer(id),
  );
  if (!layers.length) return null;
  const [hit] = map.queryRenderedFeatures([point.x, point.y], { layers });
  if (!hit) return null;
  const p = hit.properties ?? {};
  if (PILOT_LAYERS.includes(hit.layer.id)) {
    return typeof p.cid === "string" && p.cid
      ? { kind: "pilot", cid: p.cid }
      : null;
  }
  return typeof p.station === "string" && p.station
    ? { kind: "atc", callsign: p.station }
    : null;
}

/**
 * 大洋航迹的线和航迹号。点中弹一个 MapLibre 小窗，不进详情卡那一套选择：卡片是给实
 * 时的席位和飞机的，一条航迹只有两三行。线细，点中范围四周各放宽几像素。
 */
const OCEANIC_LAYERS = ["oceanic-tracks", "oceanic-labels"];
const OCEANIC_HIT_PX = 5;
let trackPopup: Popup | null = null;

function oceanicAt(point: { x: number; y: number }) {
  if (!map) return undefined;
  const layers = OCEANIC_LAYERS.filter((id) => map!.getLayer(id));
  if (!layers.length) return undefined;
  return map.queryRenderedFeatures(
    [
      [point.x - OCEANIC_HIT_PX, point.y - OCEANIC_HIT_PX],
      [point.x + OCEANIC_HIT_PX, point.y + OCEANIC_HIT_PX],
    ],
    { layers },
  )[0];
}

function closeTrackPopup() {
  trackPopup?.remove();
  trackPopup = null;
}

/** 文字一律走 `textContent`：航迹号来自外部电报，不当 HTML 拼。 */
function showTrackPopup(properties: GeoJsonProperties, at: LngLatLike) {
  if (!map) return;
  const content = oceanicPopup(properties, props.oceanicText);
  const root = document.createElement("div");
  const title = document.createElement("p");
  title.className = "font-mono text-sm font-semibold";
  title.style.color = OCEANIC_COLORS[content.system as OceanicSystem] ?? "";
  title.textContent = content.title;
  const list = document.createElement("dl");
  list.className = "mt-1 space-y-0.5 text-xs";
  for (const [label, value] of content.rows) {
    const row = document.createElement("div");
    row.className = "flex items-baseline justify-between gap-3";
    const term = document.createElement("dt");
    term.className = "shrink-0 text-muted";
    term.textContent = label;
    const detail = document.createElement("dd");
    detail.className = "text-right font-mono text-ink";
    detail.textContent = value;
    row.append(term, detail);
    list.append(row);
  }
  root.append(title, list);
  closeTrackPopup();
  trackPopup = new Popup({ className: "oceanic-popup", maxWidth: "18rem" })
    .setLngLat(at)
    .setDOMContent(root)
    .addTo(map);
}

const props = defineProps<{
  points: RoutePoint[];
  markers?: RoutePoint[];
  /**
   * 镜头焦点（`lib/mapBus.ts` 的 `MapFocus`）。按**引用**判断变没变：同一个对象
   * 留着不会再动镜头，新对象才会 —— 所以「定位到我」每次都造一个新的。
   */
  focus?: MapFocus | null;
  /** 面板盖住的那一块，MapStage 由 `panel:layout` 换算。 */
  padding?: MapPadding | null;
  /**
   * 航路网图层，已经转成线要素（`lib/airways.ts`）。
   *
   * 传进来的是**已经画好的形状**而不是原始的图：转换要用 `fixes` 查坐标、要丢掉
   * 端点缺失的航段，那是关于数据的处理，不是渲染 —— 放在这里会让这个组件同时懂
   * 两件事。
   */
  airways?: FeatureCollection | null;
  /** 航路点（航路网自己的点集），和 airways 一起来一起走。 */
  airwayFixes?: FeatureCollection | null;
  /**
   * 全部机场，画成跑道杠符号加 ICAO（属性见 `lib/airports.ts` 的 `toAirportPoints`）。
   *
   * 和 `markers` 不是一回事：`markers` 是「面板挑出来给你看的那几个」，这一层是
   * **底图的一部分** —— 缩放到一定程度就该有，不需要谁去点。
   */
  airports?: FeatureCollection | null;
  /** 全库跑道（线加端点），来自 can-db 的 `/aip/runways`。见 lib/runways.ts。 */
  runways?: FeatureCollection | null;
  /**
   * 计划里**真正在航路网上点亮了**的那些腿。
   *
   * 这一层据此决定 `ZOOM.airwaysHigh` 以上**由谁画**它们（航路网点亮，计划线让
   * 位），不是据此把它们丢掉 —— 丢掉的话那一级以下就没人画了，见 routeLines 上面
   * 那段。
   *
   * 是「标到的」而不是「有 via 的」：同上。
   */
  highlightedLegs?: Set<string> | null;
  /**
   * 航路网上要点亮的航段（每条航段的 `leg`），排好序。写进航路那几层的样式
   * （`applyStyle` / `onRouteOf`），不改航路网数据。
   */
  litLegs?: readonly string[] | null;
  /** 机场地面（滑行道、机位、等待位置、机坪），放大之后才有。见 `lib/ground.ts`。 */
  ground?: FeatureCollection | null;
  /**
   * 随数据变化的额外署名：机场地面的 ODbL 那一行。
   *
   * **和常驻的那几行一起进同一个署名控件**，不另起一块：署名被放到第二个地方，
   * 等于让人得知道该去哪儿找。空数组就是这一屏没有需要额外署名的数据。
   */
  extraAttribution?: string[];
  /** 导航台。 */
  navaids?: FeatureCollection | null;
  /** 空域多边形（扇区与限制区，按 `cls` 分色，见 `lib/aip.ts` 的 `airspaceClass`）。 */
  airspaces?: FeatureCollection | null;
  /**
   * 飞行情报区边界。
   *
   * **和 airspaces 分开一条源，不是并进去。** 两个理由，都不是洁癖：
   *
   * 一，情报区**铺满**整个区域，而 airspaces 那层带 7% 的填充 —— 铺满的东西再
   * 叠一层半透明，整张图会均匀地蒙上一层灰，越是重叠的地方越脏。情报区只画边
   * 界，一点填充都不要。
   *
   * 二，扇区和限制区是单选的叠加物（看这个就看不到那个），而情报区是常开的底
   * 子。挤进同一个单选组就意味着打开限制区会让边界消失，那正好和它该有的行为
   * 相反。
   */
  firs?: FeatureCollection | null;
  /**
   * Grid MORA 标注点，属性里带 `thousands` / `hundreds`。
   *
   * 千位百位是**两个属性**而不是一个字符串：航图上它们不是一个字号，拼好了就
   * 没法再分开排版。见 lib/mora.ts。
   */
  mora?: FeatureCollection | null;
  /**
   * 大洋航迹（`lib/oceanic.ts` 的 `toOceanicFeatures`），属性已压平成字符串。几何原样
   * 画，断开的几截不连。
   */
  oceanic?: FeatureCollection | null;
  /** 点中航迹时小窗里的两行标签，已翻译。 */
  oceanicText: OceanicPopupText;
  /** 其余在线航班。自己那架**不在**这里，见 own。 */
  traffic?: FeatureCollection | null;
  /**
   * 在线管制席位里**画成点**的那些：没并进机场标牌、也没能对上任何范围的（多半是
   * 没有进近多边形的进近）。属性里带 `callsign`、`frequency`、`facility`。
   */
  atc?: FeatureCollection | null;
  /**
   * 在线管制里**画成范围**的那些：区域 / 进近 / FSS 管的那片空域。
   *
   * 它们管的是一块地方，不是一个点 —— datafeed 给的经纬度是管制员自己的视野中心，
   * 既不是他管的空域也不在它中间，画成点读不出归属。几何和判据照 can-radar，见
   * `lib/atcCoverage.ts`。`kind` 是 `fir` / `tracon` / `ring`。
   */
  atcAreas?: FeatureCollection | null;
  /** 上面那些范围的标注点，`label` 是扇区名、「扇区 APP」或情报区代号（`kind`）。 */
  atcLabels?: FeatureCollection | null;
  /** 机场标牌（`lib/atcTags.ts`）：一个场一个点，`icao`、`mask`、`station`。 */
  atcTags?: FeatureCollection | null;
  /** 自己那架飞机，至多一个要素。 */
  own?: FeatureCollection | null;
  /** 自己这次会话的航迹，一条线（`lib/ownTrack.ts`）。 */
  ownTrack?: FeatureCollection | null;
  /** 计划航线的巡航高度，英尺。有它才画高度剖面，见 `lib/extrude.ts`。 */
  cruiseFt?: number | null;
  /**
   * 要不要倾斜。**真相在地图的 pitch 上**：手势倾斜也算，变了经 `view3d` 事件报出
   * 去；这个 prop 只在和地图此刻不一致时才动镜头。
   */
  view3d?: boolean;
  /** 降水图层开着没有。只切 `visibility`，瓦片由 MapLibre 自己取。 */
  weather?: boolean;
  /** 降水瓦片的时间桶（`lib/weather.ts` 的 `weatherBucket`），变了就换瓦片地址。 */
  weatherBucket?: number;
  /** 当前航图。VFR 时打开地面底图（`VFR_LAYER_IDS`）。 */
  chart?: EnrouteChart;
  /** VFR 瓦片版本（八位日期，SSR 的 `VFR_TILES_VERSION`）；空串是没配。 */
  vfrTiles?: string;
  /** 每加一次，地面两个 source 重取瓦片（图层菜单里的「重试」）。 */
  groundReload?: number;
  /** 专注航路：计划以外的航路网压淡（`chartStyle.ts` 的 `StyleOptions`）。 */
  routeFocus?: boolean;
  label: string;
  /**
   * 地图起不来时显示的两句话，**已翻译**。
   *
   * 以前这里显示的是 `failure` 里那个内部记号本身 —— 屏幕上会出现
   * `map-init-failed` 这样一串英文标识。它对使用者没有任何意义，而且四种语言的
   * 站点上都是英文，看起来像页面崩了而不是像一条说明。
   *
   * 记号仍然留在代码里（它是日志和分支用的），只是不再直接渲染：显示什么由外壳
   * 按语言给。
   */
  failureText: { init: string; webgl: string };
  /**
   * 署名里「情报区」那个词，**已翻译**。
   *
   * 以前署名整行写死成中文（「情报区 … · 陆地 Natural Earth」），英文、日文站上也
   * 挂着这两个汉字。外壳本来就给图层按钮翻好了「情报区」，这里直接复用那一条，
   * 不另开一个意思相同的键；「陆地」那个词删了 —— Natural Earth 是专名，单独署上
   * 在哪种语言里都读得懂。
   */
  firsLabel: string;
}>();

const container = ref<HTMLDivElement | null>(null);
/** 东南角的读数。西北角的经 `corner` 事件交给 MapStage。 */
const cornerSe = ref("");

/**
 * 起不来时说出来，而不是留一块沉默的色块。
 *
 * 这个 ref 是补上来的：上一版地图起不来时，屏幕上是 `.route-map` 的容器底色，
 * 控制台一个字都没有 —— 因为 MapLibre 的错误走的是 `map.on('error')`（没接），
 * 而底图拉取失败走的是一个静默的 catch。两条路都不说话，结果是一个**看不出**
 * **原因**的故障，只能靠翻 DOM 找 canvas 在不在来定位。
 *
 * 正常运行时仍然不为装饰性底图弹提示 —— 那条判断没变。变的是「彻底起不来」和
 * 「底图这一层没拿到」现在会各自说一句话。
 */
const failure = ref<"container" | "init" | "webgl" | null>(null);

/**
 * 上面那个记号对应的**人话**，按语言来。
 *
 * `container`（容器没挂上）和 `init` 归成同一句：对使用者来说它们是同一件事
 * ——「地图没起来」——，区别只在排查时看日志。分成两句只会让人以为自己遇到的是
 * 两种不同的毛病。
 */
const failureMessage = computed(() =>
  failure.value === "webgl" ? props.failureText.webgl : props.failureText.init,
);

let map: MapLibreMap | null = null;
let themeObserver: MutationObserver | null = null;
let resizeObserver: ResizeObserver | null = null;
const basemap = createBasemapLoader(() => map);
const attribution = createAttribution(
  () => map,
  () => ({
    firsLabel: props.firsLabel,
    extra: props.extraAttribution ?? [],
    weather: Boolean(props.weather),
    vfr: props.chart === "vfr",
  }),
  () =>
    map && props.padding
      ? map.getContainer().clientWidth -
        props.padding.left -
        props.padding.right
      : null,
);
const camera = createCamera(() => map);

/* **样式就绪的闸是这个标志，不是 `map.isStyleLoaded()`。**
 *
 * MapLibre 6 的 `isStyleLoaded()` 走的是 `style.loaded()`：只要有一个 source 的
 * `setData` 还没处理完、或者还有瓦片在加载，它就是 false。而这张图的 source 几乎
 * 一直在忙 —— 实时那三层每 30 秒换一次数据，底图和细节是异步灌的。于是 render()
 * 和 applyStyle() 拿它当闸，恰好在忙的那一刻进来的 prop 变化（换航路、换焦点、
 * 切主题）就**被整个丢掉**，直到下一次不相干的触发才补上，而之后没有任何东西会
 * 重试。
 *
 * 这两个函数真正需要的只是「source 和图层已经存在」。它们全都写在构造时那份手写
 * style 里，没有一个是后来 addSource/addLayer 加的，所以 style 一解析完就全在；
 * `setData` / `setPaintProperty` 自己也只要求 style 的 `_loaded`，不管 source 忙不
 * 忙。`load` 事件之后这个前提就永远成立（这里没有 setStyle），而 `load` 回调本身会
 * 按当前 props 补一次 render 和 applyStyle —— 在那之前被挡掉的调用什么也不丢，
 * 也就不需要另外挂一个重试。 */
let styleReady = false;

function theme(): Theme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/**
 * 角落坐标标注：读当前视野的两个角。
 *
 * `getBounds()` 平移过日界线后给的是展开的经度（`190`），读数要折回 ±180 再判东
 * 西 —— 见 `lib/mapText.ts`。只折显示，不折发给外面的视野（见 emitViewport）。
 */
function updateCorners() {
  if (!map) return;
  const b = map.getBounds();
  cornerSe.value = formatLatLon(b.getSouth(), b.getEast());
  emit("corner", formatLatLon(b.getNorth(), b.getWest()));
}

/**
 * 视野变了就说一声，让外面按框去取数据。
 *
 * **发在 `moveend` 而不是 `move`**：拖动一次会连发几十个 `move`，每个都触发一轮
 * 取数就等于把地图变成一台请求发生器。`updateCorners` 走 `move` 是因为它只读本
 * 地状态、不花钱。
 */
function emitViewport() {
  if (!map) return;
  // 视野一变就看看够不够格拉细节。它自己会挡住重复调用。
  basemap.loadDetail();
  /* 这里**不折**经度：发出去的是 MapLibre 原样的展开值，west ≤ east 恒成立，按框
     取数的那几处（MORA 分块、视野内机场）拿到的是一个连续的区间。折回 ±180 由它们
     自己在库里处理 —— 在这里折，过日界线时 west 会大于 east，区间反而断成两截。 */
  const b = map.getBounds();
  emit("viewport", {
    south: b.getSouth(),
    west: b.getWest(),
    north: b.getNorth(),
    east: b.getEast(),
    zoom: map.getZoom(),
  });
}

/** 计划航线上的机场，名字归 `route-endpoint-labels`，`airport-labels` 让出来。 */
const planAirports = computed(() => routeAirports(props.points ?? []));

/** 计划中间的点对上的航路点和导航台，名字归 `route-labels`，它们让出来。 */
const planPoints = computed(() =>
  planPointsOnChart(props.points ?? [], props.airwayFixes, props.navaids),
);

/**
 * 切主题、换计划高亮。**没有手写清单**：`themedProperties` 从 `buildStyle` 里把每个
 * 图层的 filter 和每个 paint / layout 属性列出来，这里逐个比对当前值，变了才设。新
 * 加的图层自动跟着换，以前那份手写的 `setPaintProperty` 清单漏登记过两次。
 *
 * 不随主题变的（席位色、文字）比对后原样跳过，所以席位色不会被换成平色。
 *
 * 计划高亮也走这里：点亮哪些航段写在航路那几层的 filter 和 paint 里（`onRouteOf`），
 * 航路网的数据不动 —— 换一条计划只改样式，不重传几万条航段。
 */
function applyStyle() {
  if (!map || !styleReady) return;
  for (const p of themedProperties(
    theme(),
    props.litLegs ?? [],
    planAirports.value,
    { routeFocus: Boolean(props.routeFocus), planPoints: planPoints.value },
  )) {
    if (!map.getLayer(p.layer)) continue;
    const current =
      p.kind === "filter"
        ? map.getFilter(p.layer)
        : p.kind === "paint"
          ? map.getPaintProperty(p.layer, p.name as never)
          : map.getLayoutProperty(p.layer, p.name as never);
    if (JSON.stringify(current) === JSON.stringify(p.value)) continue;
    if (p.kind === "filter") {
      map.setFilter(p.layer, p.value as never);
    } else if (p.kind === "paint") {
      map.setPaintProperty(p.layer, p.name as never, p.value as never);
    } else {
      map.setLayoutProperty(p.layer, p.name as never, p.value as never);
    }
  }
}

/**
 * 空集合。**一个共享常量，不是每次现造一个。**
 *
 * `?? { type: "FeatureCollection", features: [] }` 每次求值都得到一个新对象，于是
 * 下面那道「引用没变就不重传」的闸对所有空图层永远失效 —— 而关着的图层正是最常处
 * 于空状态的那些。
 */
const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };

/** 上一次真正灌给每个 source 的那份数据，按 source id。见 setSource。 */
const lastData = new Map<string, unknown>();

/**
 * 灌数据，**引用没变就跳过**。
 *
 * `render()` 一次要碰十八个 source，而它是被一个包含实时图层的 watch 触发的 ——
 * 那三层每 30 秒换一次。也就是说从前**每半分钟就把八千多条航段和十几万条地面线重
 * 新上传一遍**，尽管它们一个字都没改。MapLibre 收到 `setData` 就会重新解析并重建
 * 那一层的瓦片，几十万个点的重建是看得见的一顿。
 *
 * 判据用**引用相等**而不是深比较：上游那些集合是算好之后整个换掉的（`airways.value
 * = lines`），没有原地改的写法 —— 航段高亮也不改数据，改的是样式（`applyStyle`）。
 * 深比较十几万个点比重传还贵。
 */
function setSource(id: string, data: FeatureCollection | null | undefined) {
  // 交给 MapLibre 的是原始对象：上游若是深层 ref 传来的代理，序列化进 worker 时要
  // 逐个属性穿过代理，白白慢一截。
  const next = toRaw(data ?? EMPTY);
  if (lastData.get(id) === next) return;
  lastData.set(id, next);
  (map?.getSource(id) as GeoJSONSource | undefined)?.setData(next);
}

/* 这两份是**算出来的**，每次 render 都会得到新对象，引用相等那道闸拦不住它们。
 * 所以按输入记一份：输入没变就直接返回上次算好的那个，连带让 setSource 也跳过。 */
let routeMemo: {
  points: unknown;
  legs: unknown;
  out: FeatureCollection;
} | null = null;
let markerMemo: {
  markers: unknown;
  points: unknown;
  out: FeatureCollection;
} | null = null;

/** 把当前 props 灌进 source。source 已经在，只换数据 —— 不重建图层。 */
function render() {
  if (!map || !styleReady) return;

  const points = props.points ?? [];
  const markers = props.markers ?? [];

  if (
    !routeMemo ||
    routeMemo.points !== props.points ||
    routeMemo.legs !== props.highlightedLegs
  ) {
    routeMemo = {
      points: props.points,
      legs: props.highlightedLegs,
      out: routeLines(points, props.highlightedLegs),
    };
  }
  setSource("route", routeMemo.out);

  if (
    !markerMemo ||
    markerMemo.markers !== props.markers ||
    markerMemo.points !== props.points
  ) {
    markerMemo = {
      markers: props.markers,
      points: props.points,
      // 航路上的点打个标记，好让标注那一层只挑它们，见 pointFeatures。
      out: pointFeatures([
        ...markers,
        ...points.map((p) => ({ ...p, onRoute: true })),
      ]),
    };
  }
  setSource("markers", markerMemo.out);

  setSource("runways", props.runways);
  setSource("airports", props.airports);
  setSource("ground", props.ground);
  setSource("airways", props.airways);
  setSource("airwayFixes", props.airwayFixes);
  setSource("navaids", props.navaids);
  setSource("airspaces", props.airspaces);
  setSource("firs", props.firs);
  setSource("mora", props.mora);
  setSource("oceanic", props.oceanic);
  setSource("traffic", props.traffic);
  setSource("atcAreas", props.atcAreas);
  setSource("atcLabels", props.atcLabels);
  setSource("atcTags", props.atcTags);
  setSource("atc", props.atc);
  setSource("ownTrack", props.ownTrack);
  setSource("own", props.own);

  render3d();

  if (camera.applyFocus(props.focus ?? null)) return;
  camera.fitPoints([...points, ...markers]);
}

/** 此刻是不是倾斜着。立体图层的开关和 `view3d` 事件都按它。 */
let tilted = false;

/* 立体要素的宽度按整级缩放算（`widthKey`），每级重铺一次；俯视时不算。 */
let route3dMemo: {
  points: unknown;
  cruiseFt: number | null;
  key: string;
  out: FeatureCollection;
} | null = null;
let traffic3dMemo: {
  traffic: unknown;
  own: unknown;
  key: string;
  out: FeatureCollection;
} | null = null;

/** 这一级缩放下多少像素宽，换成米。纬度取视野中心，缩放取整级。 */
function widthM(px: number): { key: string; meters: number } {
  const zoom = Math.floor(map!.getZoom());
  const lat = map!.getCenter().lat;
  return {
    key: `${zoom}:${Math.round(lat)}`,
    meters: px * metersPerPixel(zoom, Math.round(lat)),
  };
}

function render3d() {
  if (!map || !styleReady || !tilted) return;
  const ribbon = widthM(3);
  const cruiseFt = props.cruiseFt ?? null;
  if (
    !route3dMemo ||
    route3dMemo.points !== props.points ||
    route3dMemo.cruiseFt !== cruiseFt ||
    route3dMemo.key !== ribbon.key
  ) {
    route3dMemo = {
      points: props.points,
      cruiseFt,
      key: ribbon.key,
      out: routeProfile(props.points ?? [], cruiseFt, ribbon.meters),
    };
  }
  setSource("route3d", route3dMemo.out);

  const cap = widthM(4);
  if (
    !traffic3dMemo ||
    traffic3dMemo.traffic !== props.traffic ||
    traffic3dMemo.own !== props.own ||
    traffic3dMemo.key !== cap.key
  ) {
    traffic3dMemo = {
      traffic: props.traffic,
      own: props.own,
      key: cap.key,
      out: trafficColumns(props.traffic, props.own, cap.meters),
    };
  }
  setSource("traffic3d", traffic3dMemo.out);
}

/**
 * 倾斜与否变了：立体图层整体开关，报给外面（按钮的按下态）。
 *
 * 俯视时立体块从正上方看就是一片平涂，会把二维航图糊掉，所以关着。开关写
 * `visibility`，不经 `applyStyle`：样式里不写这个属性，切主题不会把它改回去。
 */
function syncTilt() {
  if (!map || !styleReady) return;
  const next = map.getPitch() >= EXTRUDE.minPitch;
  if (next === tilted) return;
  tilted = next;
  for (const id of EXTRUSION_LAYERS) {
    if (map.getLayer(id)) {
      map.setLayoutProperty(id, "visibility", tilted ? "visible" : "none");
    }
  }
  render3d();
  emit("view3d", tilted);
}

/** 航图开关：VFR 时地面底图可见。写 `visibility`，不经 `applyStyle`。 */
function applyChart() {
  if (!map || !styleReady) return;
  const visibility = props.chart === "vfr" ? "visible" : "none";
  for (const id of VFR_LAYER_IDS) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visibility);
  }
}

/** 重试：两个地面 source 换上同一个地址，MapLibre 重取视野里的瓦片。 */
function reloadGround() {
  if (!map) return;
  const { origin, version } = vfrTiles();
  (map.getSource(VFR_GROUND_SOURCE) as VectorTileSource | undefined)?.setTiles([
    vfrTileUrl("ground", version, origin),
  ]);
  (map.getSource(VFR_DEM_SOURCE) as RasterDEMTileSource | undefined)?.setTiles([
    vfrTileUrl("dem", version, origin),
  ]);
}

/** 降水 source 此刻用的时间桶；`null` 是样式里那条不带 `?t=` 的初始地址。 */
let appliedWeatherBucket: number | null = null;

/**
 * 降水层开关。写 `visibility`，不经 `applyStyle`（`themedProperties` 跳过它）。隐藏
 * 时 MapLibre 不取瓦片。开着且时间桶变了时先 `setTiles` 换地址，再显示。
 */
function applyWeather() {
  if (!map || !styleReady || !map.getLayer(WEATHER_SOURCE)) return;
  const bucket = props.weatherBucket;
  if (
    props.weather &&
    bucket !== undefined &&
    bucket !== appliedWeatherBucket
  ) {
    const source = map.getSource(WEATHER_SOURCE) as
      | RasterTileSource
      | undefined;
    source?.setTiles([weatherTileUrl(bucket)]);
    appliedWeatherBucket = bucket;
  }
  map.setLayoutProperty(
    WEATHER_SOURCE,
    "visibility",
    props.weather ? "visible" : "none",
  );
}

/** 按钮要的倾斜和地图此刻不一致时才动镜头。 */
function applyView3d() {
  if (!map || !styleReady) return;
  const want = Boolean(props.view3d);
  if (want === tilted) return;
  map.easeTo({
    pitch: want ? EXTRUDE.pitch : 0,
    duration: prefersReducedMotion() ? 0 : 600,
  });
}

/** 地面瓦片的地址参数：站点 origin（worker 里要绝对地址）和版本。 */
function vfrTiles() {
  return { origin: window.location.origin, version: props.vfrTiles ?? "" };
}

onMounted(() => {
  // 这一条以前是静默 return，而它正是「有容器、没 canvas」那个现象的唯一出口 ——
  // MapLibre 的 canvas 在构造函数里同步创建，所以没有 canvas 就意味着构造没执行。
  if (!container.value) {
    failure.value = "container";
    console.error("[efb] 地图容器没有挂上，MapLibre 没有初始化");
    return;
  }

  // **WebGL 能不能拿到。** MapLibre 5 以后拿不到上下文会直接抛，而那正是「有容
  // 器、没 canvas」最像的原因。
  //
  // **探到的结果不用来提前返回。** 探针用的是默认属性，而 MapLibre 要的上下文属
  // 性和它不完全一样 —— 探针失败而地图其实能画是可能的，那时提前返回就是自己造
  // 了一次故障。所以只把结论记下来，等真的构造失败时用它挑一句说得准的话：
  // 「这台设备的浏览器没有 WebGL」和「地图初始化失败」对使用者是两种不同的处境，
  // 前者他能去开硬件加速，后者只能报障。
  let webglAvailable = true;
  try {
    const probe = document.createElement("canvas");
    webglAvailable = Boolean(
      probe.getContext("webgl2") ||
        probe.getContext("webgl") ||
        probe.getContext("experimental-webgl"),
    );
  } catch {
    webglAvailable = false;
  }

  try {
    map = new MapLibreMap({
      container: container.value,
      // 手写 style，不指向任何瓦片服务 —— 见文件顶上。内容在 `lib/chartStyle.ts`。
      style: buildStyle(theme(), [], [], { vfrTiles: vfrTiles() }),
      center: [110, 34],
      zoom: 3,
      // 内建的那个关掉，换成下面手动加的一个 —— 要的是自己那行字（VATSpy 的
      // CC BY-SA 署名），而内建控件只会列出各 source 的 attribution 字段。
      // **署名本身不是可选的**，见文件头。
      attributionControl: false,
      // 汉字用本机字体画，不请求 glyphs —— 全套 CJK 切片是几十 MB，为几个
      // 地名背这个体积不值得。
      localIdeographFontFamily:
        'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
      // 滚轮缩放恒开：地图铺满视口，页面本身不滚，不存在「滚轮停在地图上把页
      // 面卡住」那回事了。以前这里问 CSS 里三栏外壳的排布变量，那个变量随三栏外壳
      // 一起删了。
      scrollZoom: true,
      // 倾斜看立体空域和高度（`EXTRUDE`）。右键拖、Ctrl 拖或双指上下推都能倾斜。
      maxPitch: EXTRUDE.maxPitch,
    });

    // 指北针带倾斜示意：地图转过或倾斜过之后，点它回到正北俯视。右上角、署名下面：
    // 左上是模式条和工具栏（MapStage）。
    map.addControl(
      new NavigationControl({ showCompass: true, visualizePitch: true }),
      "top-right",
    );
  } catch (error) {
    // WebGL 不可用、构造参数不合法都会走到这里。以前它会作为一个未捕获异常冒到
    // Vue 的生命周期里 —— 而那条路径在生产构建下未必留下任何可读的东西。
    // WebGL 拿不到是这里最常见的一种，而它对使用者是可行动的（去开硬件加速）——
    // 所以上面那个探针的结论在这里用上，挑一句说得准的话。
    failure.value = webglAvailable ? "init" : "webgl";
    console.error("[efb] MapLibre 初始化失败:", error);
    return;
  }

  // MapLibre 的样式、瓦片、数据错误**全部**从这个事件出来，不接就等于看不见。
  map.on("error", (event) => {
    console.error("[efb] 地图错误:", event.error ?? event);
    // 降水瓦片取失败报给 useWeatherLayer，由它判断是空着那一张还是关掉整层。
    if (
      isWeatherTileFailure(event as { sourceId?: unknown; error?: unknown })
    ) {
      void weatherErrorCode(event.error).then((code) =>
        emit("weatherTile", { ok: false, code }),
      );
    }
    if (isVfrTileFailure(event as { sourceId?: unknown; error?: unknown }))
      emit("groundTile", false);
  });

  // 降水瓦片取到了。和上面的失败一起算「整层挂了」没有。
  map.on("sourcedata", (event) => {
    if (event.sourceId === WEATHER_SOURCE && event.tile)
      emit("weatherTile", { ok: true });
  });

  // 署名。CC BY-SA 4.0 要求的，不是装饰 —— can-radar 用同一份数据，署得也是同
  // 一行。陆地那份（Natural Earth）属公有领域，一并列出是礼貌不是义务。
  //
  // **放右上角，不是默认的右下角**：右下角是 `.map-corner-se` 那个坐标读数，两
  // 个都是绝对定位、都贴着同一个角，叠在一起谁也读不清。这不是审美取舍 —— 署名
  // 被盖住就等于没署。
  attribution.apply();

  /* 比例尺。航图上判断距离靠它，而这张图没有任何别的尺度参照 —— 网格线是整度
   * 的，纬度上一度约 60 海里，经度上随纬度收窄，用它读距离会错。
   *
   * 海里：和航图、飞行计划的距离单位一致。 */
  map.addControl(
    new ScaleControl({ maxWidth: 90, unit: "nautical" }),
    "bottom-right",
  );

  /* 管制标牌按名字现画（`atcTagImage.ts`）。走 resolver 而不是 `styleimagemissing`：
   * MapLibre 6 的那个事件不回填这一次请求，首次布局里标牌是空的，要等下一次重排才出
   * 现；resolver 画完的图当场交给这一次布局。resolver 没加图时 MapLibre 再发事件。 */
  map.setMissingStyleImageResolver(async (id) => {
    if (map) addAtcImage(map, id);
  });
  /* 符号在 `load` 之前就可能被要（瓦片先于 load 解析），缺了就当场补上。
   * `registerChartIcons` 跳过已注册的，重复调无害。 */
  map.on("styleimagemissing", () => {
    if (map) registerChartIcons(map);
  });

  map.on("load", () => {
    styleReady = true;
    registerChartIcons(map!);
    // 立体图层先关上，按此刻的倾斜再开（syncTilt 只在变化时动手）。
    for (const id of EXTRUSION_LAYERS) {
      map!.setLayoutProperty(id, "visibility", "none");
    }
    syncTilt();
    applyView3d();
    // 构造时的配色和高亮是那一刻取的；`load` 之前切过主题或换过计划的话，那次
    // applyStyle 被闸挡掉了，这里补上。
    applyStyle();
    applyWeather();
    applyChart();
    if (props.padding) camera.setPadding(props.padding);
    render();
    updateCorners();
    emitViewport();
    basemap.loadLand();
  });
  map.on("move", updateCorners);
  map.on("pitch", syncTilt);
  // 立体要素的宽度按整级缩放铺，缩放停下后看要不要重铺（render3d 里按级比）。
  map.on("zoomend", render3d);
  map.on("moveend", emitViewport);
  map.on("click", (event) => {
    const selection = selectionAt(event.point);
    emit("select", selection);
    closeTrackPopup();
    if (selection) return;
    const track = oceanicAt(event.point);
    if (track) showTrackPopup(track.properties, event.lngLat);
  });
  // 悬停在席位、飞机或大洋航迹上换成手指，否则没人知道这些东西点得动。
  map.on("mousemove", (event) => {
    if (!map) return;
    map.getCanvas().style.cursor =
      selectionAt(event.point) || oceanicAt(event.point) ? "pointer" : "";
  });

  resizeObserver = new ResizeObserver(() => map?.resize());
  resizeObserver.observe(container.value);

  themeObserver = new MutationObserver(applyStyle);
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
});

/* **每一个喂 source 的 prop 都必须在这里。**
 *
 * 之前这个 watch 只列了 points / markers / focus / airways 四个，而 `render()`
 * 会把**所有** source 一起写一遍 —— 于是其余图层只在"恰好有一次 airways 变化跟
 * 在它后面"时才画得出来。
 *
 * 静态图层因此一直是碰运气：情报区、MORA、导航台都是挂载时异步取的，能不能显示
 * 取决于它和航路网谁先回来。而实时那三层是**必然不显示**的 —— 它们每 30 秒换一
 * 次数据，之后再没有任何 airways 变化，所以飞机永远停在第一帧、管制永远不出现。
 *
 * 分成两个 watch，不是一个：
 *
 * - 上面那组小，来自面板的事件载荷。`useRouteLayer` 每次都整份换掉（`points.value
 *   = payload.points ?? []`），没有就地改的写法 —— 而 `render` 里那两份备忘录本来
 *   就按引用认，就地改了深比也画不出来。所以按引用比。
 * - 下面那组是**每次整体替换**的要素集合。对它们深比意味着每一次实时刷新都要遍
 *   历几万个要素（光 MORA 一层就有六万多格），而它们的引用一变就说明内容变了 ——
 *   按引用比既正确又便宜。
 */
watch(() => [props.points, props.markers, props.focus], render);

watch(
  () => [
    props.airways,
    props.airwayFixes,
    props.ground,
    props.airports,
    props.runways,
    props.highlightedLegs,
    props.navaids,
    props.firs,
    props.mora,
    props.oceanic,
    props.airspaces,
    props.traffic,
    props.atc,
    props.atcAreas,
    props.atcLabels,
    props.atcTags,
    props.ownTrack,
    props.own,
    props.cruiseFt,
  ],
  render,
);

watch(() => props.view3d, applyView3d);

/* 降水：图层开关，外加署名里 OpenWeather 那一行。 */
watch(
  () => props.weather,
  () => {
    applyWeather();
    attribution.apply();
  },
);

/* 降水：到了新的十分钟时间桶，换瓦片地址。 */
watch(() => props.weatherBucket, applyWeather);

/* 航图：VFR 时地面底图可见，署名里加 OSM 和 Copernicus。 */
watch(
  () => props.chart,
  () => {
    applyChart();
    attribution.apply();
  },
);
watch(() => props.groundReload, reloadGround);

/* 计划高亮只改样式（见 applyStyle）。`useRouteLayer` 只在点亮的那组键真变了时才换
   对象，所以按引用比。 */
watch(() => props.litLegs, applyStyle);

/* 专注航路同样只改样式。 */
watch(() => props.routeFocus, applyStyle);

/* 起降机场换了，`airport-labels` 让名字的那份清单跟着换。比代号串：面板推来内容相同的
   新数组不重设样式。 */
watch(() => planAirports.value.join(","), applyStyle);

/* 对上的点换了（换计划、航路点或导航台载入），让名字的那几份清单跟着换。比内容：拖动
   地图载入新的分块时，清单没变就不重设样式。 */
watch(() => JSON.stringify(planPoints.value), applyStyle);

/* 署名单独一个 watch，不跟着 render 走：它换的是控件不是图层数据，而 render 每
   次视野变化都会跑好几趟 —— 挂在那上面等于每拖一次地图就摘挂一次控件。 */
watch(() => [props.extraAttribution, props.firsLabel], attribution.apply, {
  deep: true,
});

/* 面板开合、抽屉拖动、换页换宽度都会改内边距。深比：MapStage 每次给的是新对象，
   而数值没变时不该再 easeTo 一次（camera 里还有一道闸）。 */
watch(
  () => props.padding,
  (padding) => {
    if (padding) camera.setPadding(padding);
    attribution.fit();
  },
  { deep: true },
);

/* 航迹换了一版（刷新）或这一层关了：小窗里那几行可能已经不是图上的了，收起来。 */
watch(() => props.oceanic, closeTrackPopup);

onBeforeUnmount(() => {
  themeObserver?.disconnect();
  resizeObserver?.disconnect();
  closeTrackPopup();
  styleReady = false;
  map?.remove();
  map = null;
});
</script>

<template>
  <div class="route-map-wrap">
    <div ref="container" class="route-map" role="img" :aria-label="label"></div>
    <!--
      起不来时说出来。一块沉默的色块会被当成「地图是空的」，而它其实是「地图没
      起来」—— 这两件事该长得不一样。
    -->
    <!--
      **显示人话，记号留在 `data-failure` 上。**

      原来这里直接渲染 `failure` 本身，于是屏幕上会出现 `map-init-failed` 这样一
      串英文标识 —— 当时的理由（样式那边写着）是"它是诊断标识、要能被原样搜到"，
      而那个理由本身是成立的，错的是把它摆在了给成员看的位置：四种语言的站点上都
      是这一串英文，读起来像页面崩了，而不像一条说明。

      两件事因此分开：成员读到的是按语言给的一句话，诊断要的记号在属性里（也在
      console 里），`document.querySelector('[data-failure]')` 一句就能拿到。
    -->
    <p v-if="failure" class="map-failure" :data-failure="failure">
      {{ failureMessage }}
    </p>

    <!-- 东南角坐标读数。西北角的在 MapStage 左上那一列里（`corner` 事件）。 -->
    <span class="map-corner map-corner-se">{{ cornerSe }}</span>
  </div>
</template>
