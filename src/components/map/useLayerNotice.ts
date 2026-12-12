/**
 * 图层层面的那几句话：这一层为什么没东西、这次会话是不是被拒过、哪几层没取到。
 *
 * 从 MapSurface.vue 搬来。每一层都往这里写，所以它单独一个文件，而不是挂在某一层
 * 身上。
 */
import { ref, type Ref } from "vue";

/**
 * 会失败、会被重试的那几层。`live` 是机组和管制共用的那一次 datafeed 取数；
 * `weather` 是降水瓦片（`useWeatherLayer`），不来自 can-db。
 * `ground` 是 VFR 地面瓦片，取自本站的 `/tiles` 路由，不来自 can-db，`noteDenied` 不清它。
 */
export type LayerId =
  | "airways"
  | "firs"
  | "navaids"
  | "mora"
  | "ctr"
  | "app"
  | "restricted"
  | "oceanic"
  | "live"
  | "weather"
  | "ground";

/**
 * 取自 can-db、会被 aipAccess 拒掉的那几层。`live`（can-fsd 的 datafeed）和
 * `firs`（随站发的静态文件）不在里面：can-db 的拒绝和它们无关，拿它去压这两层的失
 * 败提示，就是把「没取到」画成「没有」。
 */
const CAN_DB_LAYERS: ReadonlySet<LayerId> = new Set<LayerId>([
  "airways",
  "navaids",
  "mora",
  "ctr",
  "app",
  "restricted",
  "oceanic",
]);

export interface LayerNoticeLine {
  layer: string;
  text: string;
}

export interface LayerNotice {
  notices: Ref<LayerNoticeLine[]>;
  failures: Ref<LayerId[]>;
  setNotice(layer: string, text: string): void;
  clearNotice(layer: string): void;
  noteDenied(): void;
  isDeniedThisSession(): boolean;
  noteFailure(layer: LayerId): void;
  clearFailure(layer: LayerId): void;
}

export function isDenied(error: unknown): boolean {
  return error instanceof Error && /\b(401|403)\b/.test(error.message);
}

export function useLayerNotice(deniedText: string): LayerNotice {
  /**
   * 一旦 can-db 拒绝过，这次会话里就不再尝试。
   *
   * 没有 `aipAccess` 的成员每一层都会 401。默认打开之后，如果不记住这件事，他们
   * 每进一个页面就会撞三次 401 并在控制台刷三行错 —— 那既吵，又会让真正的故障淹
   * 在噪音里。**记的是"被拒过"，不是"失败过"**：网络抖动应该重试，权限不足不该。
   */
  let deniedThisSession = false;

  /**
   * 图层层面的话：每一层为什么没东西。
   *
   * 一个按需图层有三种没东西的情形，而以前只有一种会说话：
   *
   *   1. 请求失败      —— 会说（console.error + 退回关）
   *   2. 权限不够      —— **不说**，`deniedThisSession` 把它咽掉了
   *   3. 取回来是空的  —— **不说**，因为它根本不是错误：200 加一个空数组，
   *                       `toAirwayLines` 得到 0 个要素，一路顺畅地画出一张空图
   *
   * 第 3 种是线上高空航路真实发生过的处境：开关亮着、图上一条线都没有、控制台一个
   * 字都没有 —— 于是它看起来像**地图坏了**，而不是像**这一层没有数据**。
   *
   * 每层一行，按出现先后排。带 `layer` 是为了让提示跟着来源走：B 层加载成功时不该
   * 把 A 层那句话抹掉，而 A 层自己关掉时那句话必须跟着消失。
   */
  const notices = ref<LayerNoticeLine[]>([]);

  /**
   * 哪几层**没取到**，按失败先后排。和 `notices` 分开：那一组说的是「这一层是空的 /
   * 你没有权限」，这一组说的是「请求失败了，可以再试」。失败的那一层已经退回关，没
   * 有这一句的话它就是安静地消失了 —— 和「这一带没有数据」长得一模一样。
   *
   * **是一组，不是一个。** 以前只记最近一次：datafeed 失败会把同时失败的降水盖掉，
   * 降水就那样不作声地关着。
   */
  const failures = ref<LayerId[]>([]);

  function setNotice(layer: string, text: string) {
    // 权限那条是**会话级**的，压过一切按层的提示：它一旦成立，其余每一层都会因为
    // 同一个原因空着，而把「这一层没有数据」摆在最前面会让人以为换一层就好了。
    if (deniedThisSession) return;
    const rest = notices.value.filter((n) => n.layer !== layer);
    notices.value = [...rest, { layer, text }];
  }

  function clearNotice(layer: string) {
    if (notices.value.some((n) => n.layer === layer)) {
      notices.value = notices.value.filter((n) => n.layer !== layer);
    }
  }

  function noteDenied() {
    deniedThisSession = true;
    notices.value = [{ layer: "denied", text: deniedText }];
    // 被拒不是失败：那一句由权限提示来说，再挂一个「重试」只会让人去点一个永远
    // 不会成功的按钮。只撤 can-db 那几层的 —— 实时和边界的失败和权限无关，照样挂着。
    failures.value = failures.value.filter((id) => !CAN_DB_LAYERS.has(id));
  }

  function noteFailure(layer: LayerId) {
    if (deniedThisSession && CAN_DB_LAYERS.has(layer)) return;
    if (failures.value.includes(layer)) return;
    failures.value = [...failures.value, layer];
  }

  function clearFailure(layer: LayerId) {
    if (failures.value.includes(layer)) {
      failures.value = failures.value.filter((id) => id !== layer);
    }
  }

  return {
    notices,
    failures,
    setNotice,
    clearNotice,
    noteDenied,
    isDeniedThisSession: () => deniedThisSession,
    noteFailure,
    clearFailure,
  };
}
