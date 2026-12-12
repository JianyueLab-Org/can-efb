/**
 * 实时：在线机组、在线管制、自己那架和它的航迹。datafeed 每 30 秒一轮。
 *
 * 从 MapSurface.vue 搬来。两个开关共用一次取数和一个定时器，理由在下面那段原注释
 * 里。新加的只有：取数失败时在地图角上说一声（`live`），成功一次就撤掉。
 */
import { computed, ref, shallowRef } from "vue";
import type { FeatureCollection } from "geojson";
import type { MapFocus } from "@/lib/mapBus";
import { appendTrack, toTrackLine, type OwnTrack } from "@/lib/ownTrack";
import {
  fetchDatafeed,
  hasPosition,
  onlineAtis,
  onlineControllers,
  ownPilot,
  toControllerPoints,
  toOwnPoint,
  toTrafficPoints,
  type DatafeedController,
  type DatafeedPilot,
} from "@/lib/datafeed";
import {
  buildCoverage,
  coverageKey,
  indexBoundaries,
  indexTracons,
  unwrapGeoJsonCollection,
  wantsAirportCoords,
  wantsTracons,
  type BoundaryIndex,
  type TraconIndex,
} from "@/lib/atcCoverage";
import { loadFirs } from "@/lib/firTable";
import { loadAirportCodes } from "@/lib/airportCodes";
import { airportAt, loadAirportCoords } from "@/lib/airportCoords";
import BOUNDARIES_URL from "@/basemap/atc/boundaries.geojson?url";
import TRACONS_URL from "@/basemap/atc/tracon.geojson?url";
import { altitudeBand, flightLevel, isOnGround } from "@/lib/traffic";
import { writePrefs, type LayerPrefs } from "@/lib/mapPrefs";
import type { LayerNotice } from "@/components/map/useLayerNotice";

/**
 * 管制范围用的两份几何，各取一次。**不是情报区图层那份 `firs.json`**：那份筛掉了
 * 扇区划分，而画管制范围正要它们（`RJDG_01_CTR` 是 F01 扇区，不是整个福冈）。这两
 * 份和 can-radar 发的是同一批文件，见 `lib/atcCoverage.ts`。
 *
 * 失败记成 null 而不是抛：席位退回画点或画圈，下一轮再试。
 */
let boundaryIndex: BoundaryIndex | null = null;
let traconIndex: TraconIndex | null = null;

async function fetchCollection(url: string): Promise<FeatureCollection> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return unwrapGeoJsonCollection((await response.json()) as FeatureCollection);
}

let boundaryRequest: Promise<BoundaryIndex | null> | null = null;

/**
 * 同一时刻只取一份：打开管制层时先行预取，和第一份 datafeed 并行，`refreshLive`
 * 随后来要时接住同一个请求。失败清掉请求，下一轮再试。
 */
function loadBoundaryIndex(): Promise<BoundaryIndex | null> {
  if (boundaryIndex) return Promise.resolve(boundaryIndex);
  boundaryRequest ??= Promise.all([
    fetchCollection(BOUNDARIES_URL).catch(() => null),
    loadFirs(),
  ]).then(([collection]) => {
    boundaryRequest = null;
    if (collection) boundaryIndex = indexBoundaries(collection);
    return boundaryIndex;
  });
  return boundaryRequest;
}

/** 2.7 MB，只在有进近在线（或 Covering 名字要它）时才取。 */
async function loadTraconIndex(): Promise<TraconIndex | null> {
  if (!traconIndex) {
    const collection = await fetchCollection(TRACONS_URL).catch(() => null);
    if (collection) traconIndex = indexTracons(collection);
  }
  return traconIndex;
}

/** 地图上点中的东西。 */
export type MapSelection =
  | { kind: "atc"; callsign: string }
  | { kind: "pilot"; cid: string };

export function useTrafficLayer(options: {
  /**
   * 自己的 CAN ID。没登录是 null。
   *
   * **用来在 datafeed 里认出自己那架飞机**，按 CID 而不是呼号 —— 呼号是每次连线
   * 自己填的，两个人可以填成一样，而认错的后果是把别人的飞机标成"你"。
   */
  cid: string | null;
  prefs: LayerPrefs;
  notice: LayerNotice;
}) {
  const { cid, prefs, notice } = options;

  /**
   * 实时数据：在线机组、在线管制、自己那架飞机。
   *
   * ## 从一个开关拆成两个
   *
   * 这里原来是一个「实时」开关管三层，注释写的理由是「它们是同一份数据的三个部分，
   * 拆开也省不下任何请求，只是多两颗按钮」。
   *
   * **那句话只算了请求，没算屏幕。** 省不省请求确实一样，但这两层在图上是完全不同的
   * 两种噪音：一屏几十架飞机和几块铺满的管制区，想看航路的时候要关掉的往往只是其中一
   * 样。多一颗按钮换的是"能只留下要看的那层"，那笔账是划算的。
   *
   * ## 自己那架跟着机组走
   *
   * 它是机组的一员，而且是最要紧的那一个。关掉机组这一层连它一起收掉是说得通的 ——
   * 想只看管制的时候，图上留一架自己也是噪音。「定位到我」那颗按钮因此也跟着消失，这
   * 是对的：按下去没反应比没有按钮更让人怀疑。
   *
   * ## 两个开关共用一次取数
   *
   * 只要有一个开着就轮询，两个都关就停。datafeed 是一份文档，取一次两层都有 —— 分两
   * 次取才是真的浪费。
   *
   * 直接打 can-fsd 的 datafeed，不走本站反代（它公开、无鉴权、带 `ACAO: *`），理
   * 由见 lib/datafeed.ts。
   */
  const showTraffic = ref(false);
  const showAtc = ref(false);
  /** 两层里有任何一层开着，就该在轮询。 */
  const liveOn = computed(() => showTraffic.value || showAtc.value);
  /* 下面这些要素集合和按呼号 / CID 的表都是**整份换掉**、从不就地改的，所以用
     `shallowRef`：一轮几百架飞机的要素，深层代理只是白白给每个坐标数组包一层。 */
  const traffic = shallowRef<FeatureCollection | null>(null);
  /** 没并进机场标牌、也没能对上任何范围的席位（多半是没有进近多边形的进近）。画成点。 */
  const atc = shallowRef<FeatureCollection | null>(null);
  /** 区域 / FSS / 进近管的那片空域，和进近的范围圈。`lib/atcCoverage.ts`。 */
  const atcAreas = shallowRef<FeatureCollection | null>(null);
  /** 范围的标注点：扇区名、「扇区 APP」、情报区代号。 */
  const atcLabels = shallowRef<FeatureCollection | null>(null);
  /** 机场标牌：场面席位和 ATIS，一个场一张（`lib/atcTags.ts`）。 */
  const atcTags = shallowRef<FeatureCollection | null>(null);
  /**
   * 这一轮在线的席位，按呼号。点地图上的席位时从这里取详情（can-radar 的
   * `RadarDetails`）；ATIS 按它来自哪个数组记，不按 facility。
   */
  const stations = shallowRef(
    new Map<string, { station: DatafeedController; isAtis: boolean }>(),
  );
  /** 这一轮的机组，按 CID，自己那架也在里面。点飞机时从这里取详情。 */
  const pilots = shallowRef(new Map<string, DatafeedPilot>());
  /**
   * 地图上点中的那一个：一个席位（按呼号）或一架飞机（按 CID）。一次只有一张详情卡。
   * 对象下线了卡跟着消失，见下面两个 computed。
   */
  const selection = ref<MapSelection | null>(null);
  const selected = computed(() =>
    selection.value?.kind === "atc"
      ? (stations.value.get(selection.value.callsign) ?? null)
      : null,
  );
  const selectedPilot = computed(() =>
    selection.value?.kind === "pilot"
      ? (pilots.value.get(selection.value.cid) ?? null)
      : null,
  );
  const own = shallowRef<FeatureCollection | null>(null);
  /**
   * 自己的航迹，从每一轮轮询里攒（`lib/ownTrack.ts`）。只活在这次会话；关掉机组那层
   * 时只是不画，攒下的留着 —— 断得太久的话 `appendTrack` 自己会重新开始。
   */
  let track: OwnTrack | null = null;
  const ownTrack = shallowRef<FeatureCollection | null>(null);
  /** 在线管制席位数，给按钮上那个角标用。 */
  const atcCount = ref(0);
  /**
   * 自己那架飞机的当前位置，给「定位到我」用。没连线是 null，那颗按钮也就不出现。
   *
   * 单独存一份而不是从 `own` 那个要素集合里挖：挖出来要走
   * `own.features[0].geometry.coordinates`，而那串下标一旦和构造那边对不上，错法
   * 是安静地定位到别处。
   */
  const ownAt = ref<{ lat: number; lon: number; callsign: string } | null>(
    null,
  );

  /**
   * 30 秒一轮。
   *
   * 不是秒级：这是飞行前后看的图，而 datafeed 本身也是每秒重算一次快照，取得再密
   * 也只是拿到同一批数字。can-fsd 还有 `/v1/events` 增量流，管制端该用那个。
   */
  const LIVE_INTERVAL_MS = 30_000;
  let liveTimer: ReturnType<typeof setInterval> | null = null;
  /** 首次取数期间不再并发取第二次，见 toggleLive。 */
  let liveInFlight = false;
  /**
   * 取数途中又打开了另一层：等这一次回来再补取一次。
   *
   * 以前途中那次点击是直接被丢掉的 —— 按钮不亮、不报错，看起来像没点上。
   */
  let liveAgain = false;
  /** 上一轮算好的管制要素，见 refreshLive 里用它的地方。 */
  let coverageMemo: {
    key: string;
    boundaries: unknown;
    tracons: unknown;
    areas: FeatureCollection;
    labels: FeatureCollection;
    tags: FeatureCollection;
    atc: FeatureCollection;
  } | null = null;

  /**
   * 从别的标签页切回来时立刻补一次。
   *
   * 没有这一下，藏起来期间跳过的那些轮次会让画面停在最多 30 秒前 —— 而"切回来第一
   * 眼看到的是旧位置"正是这一层最不该有的样子。
   */
  function onVisible() {
    if (!document.hidden && liveOn.value) void refreshLive();
  }

  async function refreshLive() {
    // **标签页看不见就不取。** 这一层每 30 秒一次、只要开着就永远在跑 —— 而飞行包
    // 常常是开着一整晚的第二块屏。看不见的时候取回来的数据没有任何人读，却照样占
    // 着流量和 can-fsd 的一次请求。
    //
    // 不用停掉定时器：`visibilitychange` 回来时会立刻补一次（见下面），而让定时器
    // 继续空转比"停掉再重建"少一处状态。
    if (typeof document !== "undefined" && document.hidden) return;
    try {
      const feed = await fetchDatafeed();
      notice.clearFailure("live");

      /* 两层各自按自己的开关算。**取数只有一次** —— datafeed 是一份文档，管制和机组
         都在里面，分两次取才是浪费。关着的那层不去算要素，省的是 CPU 不是流量。 */
      if (showTraffic.value) {
        const mine = ownPilot(feed, cid);
        traffic.value = toTrafficPoints(
          feed,
          cid,
          altitudeBand,
          isOnGround,
          flightLevel,
          mine && hasPosition(mine)
            ? { lat: mine.latitude!, lon: mine.longitude! }
            : null,
        );
        pilots.value = new Map(feed.pilots.map((p) => [p.cid, p]));
        own.value = toOwnPoint(mine);
        // 「定位到我」那颗按钮要有一个真的坐标才有意义。刚连上、还没发过位置包
        // 的时候 datafeed 里没有经纬度（见 `lib/datafeed.ts` 的 `DatafeedPilot`），
        // 从前这里会存下一对 undefined，然后按钮照常出现、按下去把地图飞去
        // `NaN` —— MapLibre 对此的反应是整张图不动，看起来像按钮坏了。
        ownAt.value =
          mine && hasPosition(mine)
            ? {
                lat: mine.latitude!,
                lon: mine.longitude!,
                callsign: mine.callsign,
              }
            : null;
        if (ownAt.value) {
          track = appendTrack(track, { ...ownAt.value, at: Date.now() });
          ownTrack.value = toTrackLine(track);
        }
      }
      // 关着就保证是空的，而不只是不画：清空本来由关掉那一下做，这里兜一次底。
      if (!showAtc.value) {
        clearAtc();
        return;
      }

      const controllers = onlineControllers(feed);
      // ATIS 也上图（机场标牌的 A 格），但不算进角标的席位数：它不是能呼叫的席位。
      const atis = onlineAtis(feed);

      /* 区域、FSS、进近画**范围**，场面席位和 ATIS 并进机场标牌。判据整个照
         can-radar，见 `lib/atcCoverage.ts`。

         几何**按需现取**，和边界图层开不开无关：这一层默认是开的，而边界那一层可以
         关掉。进近多边形只在用得上时才取。 */
      const boundaries = await loadBoundaryIndex();
      const tracons = wantsTracons(controllers)
        ? await loadTraconIndex()
        : traconIndex;
      // 机场坐标和三字码表给机场标牌定位，和场面席位 / 进近的 Extending 用；只有区域在线
      // 时不取。
      if (wantsAirportCoords(controllers, atis)) {
        await Promise.all([loadAirportCoords(), loadAirportCodes()]);
      }
      /* 第一次要现下几何，这一段 await 里管制那层可能已经被关掉了 —— 那次关掉时已经
         清过，这里再写回去就是一个按钮灭着、图上却铺着管制区的状态。 */
      if (!showAtc.value) {
        clearAtc();
        return;
      }
      /* 席位和几何都没变就留着上一轮的要素：引用不变，RouteMap 的 setSource 跳过，
         不把情报区多边形每 30 秒重灌一遍。几何按引用比：进近多边形第一次取回来时
         要重画。 */
      const key = coverageKey(controllers, atis);
      if (
        !coverageMemo ||
        coverageMemo.key !== key ||
        coverageMemo.boundaries !== boundaries ||
        coverageMemo.tracons !== tracons
      ) {
        const coverage = buildCoverage(
          controllers,
          boundaries,
          tracons,
          airportAt,
          atis,
        );
        const points = toControllerPoints(coverage.points);
        coverageMemo = {
          key,
          boundaries,
          tracons,
          areas: coverage.areas,
          labels: coverage.labels,
          tags: coverage.tags,
          atc: {
            ...points,
            features: [...points.features, ...coverage.extended.features],
          },
        };
      }
      atcAreas.value = coverageMemo.areas;
      atcLabels.value = coverageMemo.labels;
      atcTags.value = coverageMemo.tags;
      const next = new Map<
        string,
        { station: DatafeedController; isAtis: boolean }
      >();
      for (const c of controllers)
        next.set(c.callsign, { station: c, isAtis: false });
      for (const a of atis) next.set(a.callsign, { station: a, isAtis: true });
      stations.value = next;
      // 点这一层留给**没能对上任何范围的那些** —— 它们不该从图上消失。
      atc.value = coverageMemo.atc;
      atcCount.value = controllers.length;
    } catch (error) {
      // **不关掉这一层，也不清空已画的东西。** 实时数据每 30 秒重试一次，一次抖动
      // 就把飞机从图上抹掉比让它停在 30 秒前的位置糟得多 —— 后者至少是真的发生过
      // 的位置。
      console.error("[efb:map] 实时数据加载失败:", error);
      notice.noteFailure("live");
    }
  }

  /** 管制那层清干净。关掉时、以及取数途中被关掉时都走这里。 */
  function clearAtc() {
    coverageMemo = null;
    atc.value = null;
    atcAreas.value = null;
    atcLabels.value = null;
    atcTags.value = null;
    stations.value = new Map();
    if (selection.value?.kind === "atc") selection.value = null;
    atcCount.value = 0;
  }

  /**
   * 机组和管制各一个开关，**共用一个定时器**。
   *
   * 两个都关才停轮询：datafeed 是一份文档，两层都从它来，只要还有一层开着就得继续
   * 取。定时器只有一个，因为取一次就够两层用。
   */
  async function toggleLive(which: "traffic" | "atc") {
    // **先翻状态再取数**，而不是取完再翻。中间那一段 await 是可以被再点一次的：
    // 「开」还在等第一份数据时又点了「关」，若状态留到 await 之后才写，关的那次
    // 会被开的那次覆盖 —— 界面显示关着，定时器却活着，而且没有任何办法再关掉它。
    const flag = which === "traffic" ? showTraffic : showAtc;
    const next = !flag.value;
    flag.value = next;
    prefs[which === "traffic" ? "traffic" : "atcLive"] = next;
    writePrefs(prefs);
    // 管制几何不等 datafeed 回来再取。
    if (next && which === "atc") void loadBoundaryIndex();

    if (!next) {
      // 关掉的那一层清干净。自己那架跟着机组走 —— 它是机组的一员，而且只看管制的时
      // 候，图上留一架自己也是噪音。
      if (which === "traffic") {
        traffic.value = null;
        pilots.value = new Map();
        if (selection.value?.kind === "pilot") selection.value = null;
        own.value = null;
        ownAt.value = null;
        ownTrack.value = null;
      } else {
        clearAtc();
      }
      // 另一层还开着就继续轮询，两个都关了才停。
      if (!liveOn.value && liveTimer) {
        clearInterval(liveTimer);
        liveTimer = null;
      }
      return;
    }

    /* 上一次取数还在路上：不并发再取，记一笔，等它回来补一次。状态已经翻好了，按钮
       立刻就亮；补取那次按那时的开关算，所以期间来回点几下也只落到最后的状态。 */
    if (liveInFlight) {
      liveAgain = true;
      return;
    }
    liveInFlight = true;
    try {
      do {
        liveAgain = false;
        await refreshLive();
      } while (liveAgain && liveOn.value);
    } finally {
      liveInFlight = false;
    }
    // 取数途中两层可能都被关掉了 —— 那时不该再把定时器建起来。
    // 定时器建一次就够两层用；已经在跑就别重建，否则第二个开关会把周期重新计时。
    if (liveOn.value && !liveTimer) {
      liveTimer = setInterval(() => void refreshLive(), LIVE_INTERVAL_MS);
    }
  }

  /**
   * 「定位到我」要对焦的那个点。原来这里直接写 focus；现在 focus 归航路层，这里
   * 只给出目标。
   *
   * **每次都造一个新对象**，因为 RouteMap 按引用判断 focus 变没变（否则实时数据每
   * 30 秒会把镜头拽回来一次）。连点两次要都生效，就不能复用同一个对象。
   */
  function locateTarget(): MapFocus | null {
    const at = ownAt.value;
    if (!at) return null;
    return { kind: "point", lat: at.lat, lon: at.lon };
  }

  /**
   * 挂载时按偏好恢复。两层各自恢复，**不调两遍 toggleLive**：两层共用一次取数，直
   * 接把状态摆好、交给一次 refresh 就够了。
   */
  function start(saved: LayerPrefs) {
    document.addEventListener("visibilitychange", onVisible);
    if (saved.traffic) showTraffic.value = true;
    if (saved.atcLive) {
      showAtc.value = true;
      void loadBoundaryIndex();
    }
    if (liveOn.value) {
      void refreshLive();
      liveTimer = setInterval(() => void refreshLive(), LIVE_INTERVAL_MS);
    }
  }

  /**
   * 定时器必须停。这块地图是 `transition:persist` 的，一般不会走到这里 —— 但真走
   * 到了而定时器还活着，就是一个每 30 秒发一次请求、谁也看不见的泄漏。
   */
  function stop() {
    if (liveTimer) clearInterval(liveTimer);
    liveTimer = null;
    document.removeEventListener("visibilitychange", onVisible);
  }

  return {
    showTraffic,
    showAtc,
    liveOn,
    traffic,
    atc,
    atcAreas,
    atcLabels,
    atcTags,
    selection,
    selected,
    selectedPilot,
    own,
    ownTrack,
    atcCount,
    ownAt,
    toggleLive,
    refreshLive,
    locateTarget,
    start,
    stop,
  };
}

export type TrafficLayer = ReturnType<typeof useTrafficLayer>;
