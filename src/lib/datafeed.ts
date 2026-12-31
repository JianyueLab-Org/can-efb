/**
 * 实时数据源：在线管制、在线航班、以及**自己那架飞机**。
 *
 * ## 直接打 can-fsd，不走本站的反代
 *
 * datafeed 是**公开且不需要鉴权**的，而且带 `Access-Control-Allow-Origin: *`
 * （核对过），所以岛屿直连就行 —— can-radar 的岛屿也是这么做的。
 *
 * 这一条和本站「浏览器只打同源」的规矩不冲突，因为那条规矩的理由是**会话 cookie
 * 和 CORS**：`api.ceruleanavi.net` 要带凭据，所以必须同源转发。这里一个凭据都不
 * 涉及，转发一道只会多一跳延迟和一处可能出错的地方。
 *
 * 顺带说清楚一件事：`/api/v1/track` 仍然**不在**反代白名单里，那是另一回事 ——
 * 它是 can-api 里**某个 CID 的历史航迹**，不是在线名单。
 *
 * ## 轮询，不用 SSE
 *
 * can-fsd 还有 `/v1/events`（同一份文档的增量流），管制端应该用它。这里不用：
 * 这是一张飞行前后看的图，30 秒的粒度绰绰有余，而 SSE 要自己处理重连、退避和
 * 「掉线了但页面还在」这三件事 —— 为一个不需要秒级刷新的图层背这些不划算。
 *
 * ## 类型逐字取自 can-radar 的 `radarTypes.ts`
 *
 * 是**复制**，不是共享包 —— 和 `geo.ts` 一样的判断，理由见那个文件。但这里有一
 * 条比 geo.ts 更硬的保障：这份契约由 can-fsd 的 `testdata/datafeed_golden.json`
 * 金文件盯着，**加字段是自由的，改名或改类型不是**。
 *
 * 所以下面这个不对称是**真的**，不是笔误：**飞行员的经纬度是 JSON 数字，管制员
 * 的是 JSON 字符串**。照着写，别顺手"统一"成一种。
 */

import type { Feature, FeatureCollection } from "geojson";
import { distanceNm } from "@/lib/geo";
import { isOnGround } from "@/lib/traffic";

/** can-fsd 自己的 HTTP 监听（`:20350`）发布在这个域下。 */
const FSD_ORIGIN = "https://data.ceruleanavi.net";

export const DATAFEED_URL = `${FSD_ORIGIN}/v1/data.json`;

/** `raw_data` 和 `remarks` 在公开数据源里恒为空串，所以不声明。 */
export interface DatafeedFlightPlan {
  aircraft: string;
  alternate: string;
  arrival: string;
  cruise_tas: string;
  cruising_altitude: string;
  departure: string;
  depatime: string;
  flight_rules: string;
  route: string;
}

/**
 * 一架在线的飞机。
 *
 * **位置和姿态那几项全是可选的，这是照着生产者写的，不是防御性编程。**
 * can-fsd 把它们声明成 `omitempty` 的指针
 * （`internal/api/datafeed.go`），并且只在 `HasPosition()` 为真时才填 ——
 * 一个刚连上、还没发过位置包的飞行员，他的条目里这几个键**根本不存在**，
 * 那边还有一条 `TestUnpositionedClientOmitsCoordinates` 钉着这件事。
 *
 * 从前这里写的是必填。类型说了谎，于是每一处读它的地方都在无保护地用：
 * `coordinates: [p.longitude, p.latitude]` 会得到 `[undefined, undefined]`
 * —— 一份不合法的 GeoJSON 直接喂给 MapLibre —— 而 TypeScript 一声不吭，因为
 * 按类型说这两个值是 number。
 */
export interface DatafeedPilot {
  /** 见接口顶上的说明：没发过位置包的飞行员没有这个键。 */
  altitude?: number;
  callsign: string;
  cid: string;
  flight_plan?: DatafeedFlightPlan;
  /** 见接口顶上的说明。 */
  groundspeed?: number;
  /** 见接口顶上的说明。 */
  heading?: number;
  /** **数字。** 管制员那边是字符串，见文件头。见接口顶上的说明：可以不存在。 */
  latitude?: number;
  logon_time: string;
  /** 见接口顶上的说明：可以不存在。 */
  longitude?: number;
  /** 占着这架飞机雷达标牌的管制员呼号；没人接管时不存在。 */
  tracked_by?: string;
  /** 见接口顶上的说明。 */
  transponder?: number;
}

/** `name` 在公开数据源里恒为空串，飞行员那边也一样，所以都不声明。 */
export interface DatafeedController {
  callsign: string;
  cid: string;
  facility: number;
  frequency: string;
  /** **字符串。** 飞行员那边是数字，见文件头。 */
  latitude: string;
  logon_time: string;
  longitude: string;
  rating: number;
  text_atis: string[];
  /**
   * 视野半径，海里。can-radar 那份类型里有，这里原来没抄 —— 画进近的范围圈（找不到
   * 进近多边形时的替身，`lib/atcCoverage.ts`）要用它。可选：老一点的 can-fsd 不给。
   */
  visual_range?: number;
}

export interface Datafeed {
  atis: DatafeedController[];
  controllers: DatafeedController[];
  general: {
    atc: number;
    pilots: number;
    update: string;
    update_timestamp: number;
  };
  pilots: DatafeedPilot[];
}

/**
 * 上一次取回来的那份，和它是什么时候取到的。`DATAFEED_REUSE_MS` 之内再要就直接给它。
 *
 * 概览页和地图的实时层在同一个标签页里各取一次：打开概览时两边同时要，从前是两个一
 * 模一样的请求。复用窗口比轮询间隔（30 秒）短得多，不会让轮询拿到旧数据。
 *
 * 调用方拿到的是**同一个对象**，只读不改 —— `onlineControllers` / `onlineAtis`
 * 都先复制再排序。
 */
const DATAFEED_REUSE_MS = 5_000;
let lastFeed: { at: number; feed: Datafeed } | null = null;
/** 正在路上的那一次。并发的调用共用它，失败不留。 */
let feedInFlight: Promise<Datafeed> | null = null;

export function fetchDatafeed(): Promise<Datafeed> {
  if (lastFeed && Date.now() - lastFeed.at < DATAFEED_REUSE_MS) {
    return Promise.resolve(lastFeed.feed);
  }
  if (feedInFlight) return feedInFlight;
  const request = (async () => {
    const response = await fetch(DATAFEED_URL, { cache: "no-store" });
    if (!response.ok) throw new Error(`datafeed: ${response.status}`);
    const feed = (await response.json()) as Datafeed;
    lastFeed = { at: Date.now(), feed };
    return feed;
  })();
  feedInFlight = request;
  request.then(
    () => (feedInFlight = null),
    () => (feedInFlight = null),
  );
  return request;
}

/**
 * 席位代号，键是 datafeed 的 `facility`。
 *
 * 逐字取自 can-radar 的 `lib/facilities.ts` —— **7 是 ATIS**，那边的注释特意记
 * 了它曾被错标成 FSS。
 */
const FACILITIES: Record<number, string> = {
  0: "OBS",
  1: "FSS",
  2: "DEL",
  3: "GND",
  4: "TWR",
  5: "APP",
  6: "CTR",
  7: "ATIS",
};

export function facilityLabel(facility: number): string {
  return FACILITIES[facility] ?? "—";
}

/**
 * 自己那架飞机。
 *
 * **按 CID 匹配，不按呼号。** 呼号是每次连线自己填的，两个人可以填成一样；CID 是
 * 账号。匹配错了的后果是把别人的飞机标成"你"，而屏幕上完全看不出来。
 */
export function ownPilot(
  feed: Datafeed | null,
  cid: string | null,
): DatafeedPilot | null {
  if (!feed || !cid) return null;
  return feed.pilots.find((p) => p.cid === cid) ?? null;
}

/**
 * 在线管制，排好序。
 *
 * `atis` 和 `controllers` 是分开的两个数组，**这里只要 controllers** —— ATIS 机
 * 器人不是能呼叫的席位，混进列表会让人对着一个没人的频率喊。
 *
 * 按呼号排，因为同一个机场的席位呼号前缀相同，排出来自然是挨着的。
 */
export function onlineControllers(feed: Datafeed | null): DatafeedController[] {
  if (!feed) return [];
  return [...feed.controllers].sort((a, b) =>
    a.callsign.localeCompare(b.callsign),
  );
}

/**
 * 在线的 ATIS 通播。
 *
 * **和上面那个分开，这是它存在的全部意义。** 上面那句注释说的是"ATIS 不该混进可
 * 呼叫的席位列表"，那条判断没变 —— 变的是它不再被整个丢掉：ATIS 的正文正是放行前
 * 和进场前要听的那一段，对飞行包来说是最有用的实时文本之一。所以摆在另一处，标题
 * 上就写明它是通播而不是席位。
 *
 * **怎么认出一条是 ATIS，看它来自哪个数组，不看 `facility`。** can-radar 在它的
 * `groupStations` 里记着这一条：一条 ATIS 连接的 `facility` 不一定是 7。所以这里
 * 只读 `feed.atis`，绝不去 `controllers` 里按 `facility === 7` 捞。
 */
export function onlineAtis(feed: Datafeed | null): DatafeedController[] {
  if (!feed) return [];
  return [...feed.atis].sort((a, b) => a.callsign.localeCompare(b.callsign));
}

// ---------------------------------------------------------------- 转成图层要素

/**
 * 管制员的经纬度是**字符串**，这里是唯一需要为它写解析的地方，回 `[lon, lat]`。
 *
 * 解不出来（空串、脏值）或是 (0,0) 就回 null：datafeed 里管制员的坐标是他自己的
 * 视野中心，不是必填项，没报时两个都是 0 —— 一个落在几内亚湾的席位比不画更糟，
 * 因为它看起来像真的。只有一个是 0 的是赤道或本初子午线上的真坐标。
 */
export function controllerCoord(
  c: Pick<DatafeedController, "latitude" | "longitude">,
): [number, number] | null {
  const lat = parseCoord(c.latitude);
  const lon = parseCoord(c.longitude);
  if (lat == null || lon == null || (lat === 0 && lon === 0)) return null;
  return [lon, lat];
}

function parseCoord(value: string): number | null {
  // `Number("")` 是 0，空串要先挡掉。
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function toControllerPoints(
  list: DatafeedController[],
): FeatureCollection {
  const features: Feature[] = [];
  for (const c of list) {
    const at = controllerCoord(c);
    if (!at) continue;
    const [lon, lat] = at;
    features.push({
      type: "Feature",
      properties: {
        callsign: c.callsign,
        // 点这个点时要弹出的那个席位。这里和呼号相同；Extending 出去的那些点
        // （`lib/atcCoverage.ts`）呼号是扩出去的，`station` 仍是原席位。
        station: c.callsign,
        // 频率是飞行员真正要的那一样，和呼号一起进标注。
        frequency: c.frequency,
        // **席位类型进要素，好让地图按它分色。** 以前这一层所有点是同一个琥珀色，
        // 于是塔台和区域在图上长得一模一样；而这两者对飞行员是完全不同的两件事。
        // 颜色表在 `lib/atc.ts`，和列表用的是同一份。
        facility: c.facility,
      },
      geometry: { type: "Point", coordinates: [lon, lat] },
    });
  }
  return { type: "FeatureCollection", features };
}

/**
 * 其余在线航班。**自己那架排除在外** —— 它单独一层，画法不一样。
 *
 * 要素上带的东西比从前多，都是**给画法用的**，不是备着以后可能有用：
 *
 * - `band` —— 高度落进第几档，地图按它取色。**在这里算好而不是把 `altitude` 丢给
 *   地图**：分档规则是产品判断（见 `lib/traffic.ts` 里 `-100` 那一下），写成
 *   MapLibre 的 `step` 表达式等于把它抄成第二份。
 * - `onGround` —— 地面上的画得小而淡。一个大机场停着几十架飞机、全叠在一个点上，
 *   会把周围的航路和航路点整片糊掉，而"谁停在机坪上"是这张图上最不需要的信息。
 * - `level` —— `FL350` 那种写法，放大到看得清时标出来。
 */
export function toTrafficPoints(
  feed: Datafeed | null,
  cid: string | null,
  // 三个回调都收得下 `undefined`，因为传给它们的三个字段都是可选的（见
  // `DatafeedPilot`）。`lib/traffic.ts` 里的三个实现本来就是这个签名，而且各
  // 自对"没有值"给了一个想清楚过的答案 —— 尤其是 `isOnGround`，缺地速时算在
  // 地面（判错的方向有讲究，见那边的注释）。
  bandOf: (altitude: number | null | undefined) => number,
  onGroundOf: (groundspeed: number | null | undefined) => boolean,
  levelOf: (altitude: number | null | undefined) => string,
  // 自己的位置。给了就算每架到自己的大圆海里数（`near`），标注按它排先后。
  ownAt?: { lat: number; lon: number } | null,
): FeatureCollection {
  const features: Feature[] = [];
  for (const p of feed?.pilots ?? []) {
    if (cid && p.cid === cid) continue;
    // **没报过位置的飞机不画。** 刚连上还没发位置包的飞行员没有经纬度，
    // 从前这里会给他造一个 `[undefined, undefined]` 的要素。画在原点也不是
    // 出路：几内亚湾上凭空多一架飞机，比这架飞机暂时不出现更难解释。
    if (!hasPosition(p)) continue;
    features.push({
      type: "Feature",
      properties: {
        callsign: p.callsign,
        // 点这架飞机时按它找详情。CID 而不是呼号：两个人可以填同一个呼号。
        cid: p.cid,
        heading: p.heading,
        band: bandOf(p.altitude),
        // MapLibre 的过滤和表达式对布尔支持得别扭，用 0/1 省去一层判断。
        onGround: onGroundOf(p.groundspeed) ? 1 : 0,
        level: levelOf(p.altitude),
        // 倾斜视角的高度柱用（`lib/extrude.ts`）。取整到百英尺，理由同 toOwnPoint。
        altitude: Math.round((p.altitude ?? 0) / 100) * 100,
        // 离自己多少海里；不知道自己在哪时全是 0（标注退回原来的先后）。
        near: ownAt
          ? distanceNm([ownAt.lat, ownAt.lon], [p.latitude!, p.longitude!])
          : 0,
      },
      // 上面 `hasPosition` 已经确认过两个都是有限数，这里的 `!` 是给编译器
      // 的，不是一次赌博。
      geometry: { type: "Point", coordinates: [p.longitude!, p.latitude!] },
    });
  }
  return { type: "FeatureCollection", features };
}

/**
 * 这架飞机报过位置吗？
 *
 * `Number.isFinite` 而不是 `!= null`：键缺席时是 `undefined`，而 JSON 里一个
 * `null` 或者一个 `NaN` 同样画不出点来。GeoJSON 的坐标必须是有限数，把
 * `undefined` 塞进去得到的不是"画在原点"，是一份不合法的文档 —— MapLibre 对它
 * 的反应取决于版本，而没有一种反应是有用的。
 */
export function hasPosition(pilot: DatafeedPilot): boolean {
  return Number.isFinite(pilot.latitude) && Number.isFinite(pilot.longitude);
}

/** 自己那架飞机，单要素。没连线时是空集合。 */
export function toOwnPoint(pilot: DatafeedPilot | null): FeatureCollection {
  // 「没连线」和「连上了但还没发位置包」在图上是同一件事：没有点可画。后者从
  // 前会走进下面那段，造一个坐标是 undefined 的要素。
  if (!pilot || !hasPosition(pilot)) {
    return { type: "FeatureCollection", features: [] };
  }
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {
          callsign: pilot.callsign,
          cid: pilot.cid,
          heading: pilot.heading,
          // 高度取整到百英尺：datafeed 给的是逐英尺的瞬时值，标注上会跳个不停，
          // 而这张图上没有任何决定取决于那几十英尺。
          // 高度和地速和位置是同一组键，一起出现一起缺席；但它们只是标注上
          // 的两个数字，缺了写 0 比让整个要素消失合理。
          altitude: Math.round((pilot.altitude ?? 0) / 100) * 100,
          groundspeed: Math.round(pilot.groundspeed ?? 0),
          // 地面上不画航向楔。判法和机组那层同一个（`isOnGround`）。
          onGround: isOnGround(pilot.groundspeed) ? 1 : 0,
        },
        geometry: {
          type: "Point",
          coordinates: [pilot.longitude!, pilot.latitude!],
        },
      },
    ],
  };
}
