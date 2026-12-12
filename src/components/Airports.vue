<script lang="ts">
import { navigate } from "astro:transitions/client";

/** 机场页的路径和挂着的实例数，`<script setup>` 里写。 */
let airportsPath: string | null = null;
let mountedCount = 0;

/*
 * 本页记的 null 条目，Astro 的路由器不管（见下面组件的文件头）。从别的页面「前进」或
 * 「后退」到其中一条时，地址变了、页面却还是别的那一页 —— 这里补一次导航，把机场页
 * 换上来。机场页挂着时它自己处理，这里不动。
 */
if (typeof window !== "undefined") {
  window.addEventListener("popstate", (event) => {
    if (event.state !== null || mountedCount > 0) return;
    if (!airportsPath || location.pathname !== airportsPath) return;
    void navigate(location.href, { history: "replace" });
  });
}
</script>

<script setup lang="ts">
/**
 * 机场索引。数据来自 **can-db**（航行资料库），挂载后在浏览器里取。
 *
 * **不在 SSR 里取。** 服务端先问 can-api 会话、再问 can-db 全表，两次串行往返都走
 * 公网域名，点进这一页要等它们全部回来才换页。列表要输入后才显示，等它没有换来
 * 任何东西：先出页面，列表在后台到。取数走 `/api/db/aip/airports`，那条本来就在
 * 本站反代白名单上（地面图层的机场索引也读它）。
 *
 * **整张列表都推给地图，走 `markers` 而不是 `points`。** 那两个字段的区别不是样
 * 式：`points` 会被顺次连成一条航路线（那是 RouteMap 的用途），几百个机场塞进去
 * 就是一团面条。`markers` 只画点。
 *
 * 点某一行时**不重推整层**，只多带一个 `focus`：地图把镜头对过去，不重新框住全
 * 国 —— 否则用户刚才的缩放会被每一次点击丢掉一遍。
 *
 * ## 打开的机场写在地址栏里
 *
 * `/airports?icao=ZSPD&tab=charts`：能收藏、能分享，浏览器的「后退」回到列表而不是
 * 离开这一页。打开一个机场 `pushState`，换标签 `replaceState`（后退不在两个标签之
 * 间来回翻）。路由本身不变，`/airports` 登记在 can-ui 的 SITE_PAGES 里。
 *
 * **Astro 的 ClientRouter 也听 `popstate`，而且先于这里。** 带 state 的条目它当成自
 * 己的：同一页之间后退，它也会重新取一遍整页再换上 —— 岛屿重挂，搜索词和焦点全丢。
 * 它只放过 state 为 null 的条目（浏览器为锚点建的那种），所以这一页在历史里记的条目
 * 一律是 null：第一次打开机场时先把当前这条换成 null，再推。离开这一页再回来时这些
 * 条目它不管，由文件末尾模块级的那个监听把页面接回来（`navigate`）。
 */
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  watch,
} from "vue";
import { Icon } from "@jianyuelab-org/can-ui";
import { createTranslator } from "@/lib/i18n";
import { focusMap, publishToMap } from "@/lib/mapBus";
import { loadFlightPlan } from "@/lib/planStore";
import { unwrapList } from "@/lib/aip";
import { dbFetch, hideNaip } from "@/lib/naip";
import { fromDbResponse, LOADING, type RequestState } from "@/lib/requestState";
import StateCard from "@/components/ui/StateCard.vue";
import Field from "@/components/ui/Field.vue";
import AirportDetail from "./AirportDetail.vue";
import type { AirportRow as Airport } from "@/lib/airports";

const props = defineProps<{
  aipAccess: number;
  messages: Record<string, unknown>;
}>();
const t = createTranslator(props.messages);

const state = ref<RequestState<Airport[]>>(LOADING);
const airports = computed(() =>
  state.value.kind === "data" ? state.value.data : [],
);

/**
 * **走 `dbFetch`，不是裸 `fetch`。** 浏览器里的每一次 `/api/db/*` 都必须走
 * `dbFetch`：它按当下的开关状态加 `?unrestricted=1`。裸 `fetch` 会漏掉这个参数，
 * 于是这一页会无视成员在设置页打开的「隐藏 NAIP」，和这张图上其余每一次浏览器发起
 * 的请求都不一致（`lib/naip.ts`）。
 */
/** 每次取数加一。回来时代号变了就丢掉：连着切两次开关，先发的可能后到。 */
let seq = 0;

async function load() {
  const mine = ++seq;
  state.value = LOADING;
  const response = await dbFetch("aip/airports").catch(() => null);
  if (mine !== seq) return;
  if (!response) {
    state.value = { kind: "error", status: 0 };
    return;
  }
  const list = response.ok
    ? unwrapList<Airport>(await response.json().catch(() => null))
    : null;
  if (mine !== seq) return;
  state.value = fromDbResponse(
    response.ok,
    response.status,
    list,
    (l) => !l.length,
  );
  applyQuery();
}

onMounted(() => {
  pagePath = location.pathname;
  airportsPath = pagePath;
  mountedCount++;
  window.addEventListener("popstate", onPopState);
  void load();
  void loadPlanAirports();
});
onBeforeUnmount(() => {
  mountedCount--;
  window.removeEventListener("popstate", onPopState);
});
// 「显示受限汇编」变了（设置页，或另一个标签页）：列表按新级别重取。
watch(hideNaip, () => void load());

// ---------------------------------------------------------------- 地址栏

type DetailTab = "info" | "charts";
/**
 * 当前这条是本页从列表推出来的（它前面一条就是列表）。「返回列表」据此决定是后退一
 * 步，还是原地把地址换回列表（深链接直接打开时，前面没有列表那一条）。
 */
let openedFromList = false;
let pagePath = "/airports";
const tab = ref<DetailTab>("info");

function readQuery(): { icao: string; tab: DetailTab } {
  const params = new URLSearchParams(location.search);
  return {
    icao: (params.get("icao") ?? "").trim().toUpperCase(),
    tab: params.get("tab") === "charts" ? "charts" : "info",
  };
}

function urlFor(icao: string | null, value: DetailTab): string {
  if (!icao) return pagePath;
  const params = new URLSearchParams({ icao });
  if (value === "charts") params.set("tab", "charts");
  return `${pagePath}?${params}`;
}

/**
 * 照地址栏摆：有 `icao` 就开那个机场，没有就回列表。列表还没到时什么都不做，到了
 * 再调一次（`load` 末尾）。库里没有这个代号（比如换了级别后看不到了）就回列表，
 * 把代号放进搜索框 —— 下面那句「没有匹配的机场」正是实情。
 */
function applyQuery() {
  if (state.value.kind !== "data") return;
  const q = readQuery();
  if (!q.icao) {
    if (selected.value) closeDetail();
    return;
  }
  const airport = airports.value.find((a) => a.icao === q.icao);
  if (!airport) {
    if (selected.value) closeDetail();
    query.value = q.icao;
    return;
  }
  tab.value = q.tab;
  if (selected.value?.icao !== airport.icao) open(airport);
}

/** 带 state 的条目归 Astro 管（见文件头），null 的才是本页记的。 */
function onPopState(event: PopStateEvent) {
  if (location.pathname !== pagePath || event.state !== null) return;
  openedFromList = readQuery().icao !== "";
  applyQuery();
}

watch(tab, (value) => {
  if (!selected.value) return;
  history.replaceState(history.state, "", urlFor(selected.value.icao, value));
});

async function reload() {
  await load();
  // 重试成功时 StateCard 的「重试」按钮跟着 error 状态一起消失，焦点会掉回
  // <body>——只有 `data` 换来搜索框；`empty` 没有可聚的输入框，留给下一段代码
  // 处理不到也不报错（`searchInput.value` 那时是 null）。
  if (state.value.kind === "data") {
    await nextTick();
    searchInput.value?.focus();
  }
}

const query = ref("");
const selected = ref<Airport | null>(null);

/** 搜索框的元素引用，重试成功和从详情返回都要把焦点收回这里。 */
const searchInput = ref<HTMLInputElement | null>(null);

/**
 * 列表里每一行的按钮引用，按 ICAO 存。**只会留下当前渲染着的那些** —— Vue 在元
 * 素卸载时把函数式 ref 调成 `null`，所以从详情返回时不必自己清理旧条目。
 */
const resultRefs = new Map<string, HTMLButtonElement>();

function setResultRef(icao: string, el: Element | null) {
  if (el) resultRefs.set(icao, el as HTMLButtonElement);
  else resultRefs.delete(icao);
}

/**
 * 「返回列表」。从列表点进来的，后退一步（地址栏和后退键是同一件事）；从深链接直接
 * 打开的，后面没有列表那一条，原地把地址换回 `/airports`。
 */
function back() {
  if (openedFromList) {
    history.back();
    return;
  }
  history.replaceState(history.state, "", pagePath);
  closeDetail();
}

/**
 * 从详情回到列表：焦点必须跟着走，否则「返回列表」按钮随 AirportDetail 一起卸
 * 载，焦点会静静地掉回 `<body>` —— 读屏用户和纯键盘用户都感觉不到自己回到了哪
 * 里。优先落回刚才选中的那一行（多半还在原地：`query` 没变），它已经不在筛选结
 * 果里就退回搜索框——那是这个视图里恒在的东西。
 */
function closeDetail() {
  const icao = selected.value?.icao;
  selected.value = null;
  tab.value = "info";
  nextTick(() => {
    const item = icao ? resultRefs.get(icao) : undefined;
    (item ?? searchInput.value)?.focus();
  });
}

/** 一次最多列这么多条。见 `filtered`。 */
const MAX_RESULTS = 12;

/**
 * **不打字就不列。**
 *
 * 从前空查询返回的是全量 433 个机场，于是这一页打开就是一面墙 —— 要找一个场得先
 * 滚过几百张卡片，而搜索框本来就是为这件事存在的。现在空查询给空列表，输入才出
 * 结果，并且截到 12 条：再多就又变回那面墙了，而超过 12 条通常意味着该多打一个
 * 字母，不是该往下滚。
 *
 * 截断要**说出来**（见模板里那句），否则「我搜的场明明有，怎么不在里面」是查不
 * 出原因的 —— 悄悄截断和没有那条数据在屏幕上长得一模一样。
 */
const filtered = computed(() => {
  const q = query.value.trim().toUpperCase();
  if (!q) return [];
  return airports.value
    .filter(
      (a) =>
        a.icao.includes(q) ||
        (a.name ?? "").toUpperCase().includes(q) ||
        (a.fir ?? "").toUpperCase().includes(q),
    )
    .slice(0, MAX_RESULTS);
});

/** 命中总数，用来判断有没有被截断。 */
const matchCount = computed(() => {
  const q = query.value.trim().toUpperCase();
  if (!q) return 0;
  return airports.value.filter(
    (a) =>
      a.icao.includes(q) ||
      (a.name ?? "").toUpperCase().includes(q) ||
      (a.fir ?? "").toUpperCase().includes(q),
  ).length;
});

/** 从列表里挑中：开它，并在历史里记一条（null 条目，见文件头）。 */
function show(airport: Airport) {
  tab.value = "info";
  if (history.state !== null) history.replaceState(null, "", location.href);
  history.pushState(null, "", urlFor(airport.icao, "info"));
  openedFromList = true;
  open(airport);
}

/**
 * 打开一个机场：**只推那一个**，不铺全量，再把镜头对过去。
 *
 * 从前这里推的是 433 个机场的全量点集，而且一进页面就推。两个后果：地图变成一片
 * 麻点，看不出任何东西；更要紧的是它**盖掉了成员自己那条飞行计划** —— 地图是常
 * 驻的，打开机场页等于把手上正在飞的那件事从图上抹掉。
 *
 * 现在这一页不主动往图上放任何东西。选中一个机场才推它一个，并把视野对过去。
 *
 * 先推点、再对焦，顺序是要紧的：地图收到新的点会把旧焦点作废（否则它不框选新内
 * 容），对焦要落在那之后。
 */
function open(airport: Airport) {
  selected.value = airport;
  publishToMap({
    markers: [
      {
        ident: airport.icao,
        lat: airport.lat,
        lon: airport.lon,
        kind: "airport",
      },
    ],
    label: airport.name ? `${airport.icao} · ${airport.name}` : airport.icao,
  });
  focusMap({ kind: "point", lat: airport.lat, lon: airport.lon, zoom: 10 });
}

// ---------------------------------------------------------------- 本次飞行的机场

type PlanRole = "departure" | "arrival" | "alternate";
const PLAN_ROLES: PlanRole[] = ["departure", "arrival", "alternate"];
const quickTitleId = useId();
const planCodes = ref<Partial<Record<PlanRole, string>> | null>(null);

/**
 * 搜索框空着时摆出计划里的起飞、落地、备降：最常查的就是这三个。读不到计划就不摆
 * —— 那一块不出现不等于说「你没有计划」，下面的提示照常。
 */
async function loadPlanAirports() {
  const result = await loadFlightPlan<Record<PlanRole, string>>();
  planCodes.value = result.ok ? result.data : null;
}

const quickPicks = computed(() => {
  const codes = planCodes.value;
  if (!codes) return [];
  const seen = new Set<string>();
  const out: { role: PlanRole; airport: Airport }[] = [];
  for (const role of PLAN_ROLES) {
    const code = (codes[role] ?? "").trim().toUpperCase();
    if (!code || seen.has(code)) continue;
    const airport = airports.value.find((a) => a.icao === code);
    if (!airport) continue;
    seen.add(code);
    out.push({ role, airport });
  }
  return out;
});
</script>

<template>
  <StateCard
    v-if="state.kind === 'loading'"
    kind="loading"
    :title="t('common.loading')"
  />
  <!-- 没权限是大多数飞行员的常态，不是故障：说清楚谁能开通。 -->
  <StateCard
    v-else-if="state.kind === 'forbidden'"
    kind="forbidden"
    :title="t('airports.denied.title')"
    :body="t('airports.denied.body')"
  />
  <StateCard
    v-else-if="state.kind === 'error'"
    kind="error"
    :title="t('airports.error.title')"
    :body="t('airports.error.body')"
    :retry-label="t('common.retry')"
    @retry="reload"
  />
  <StateCard
    v-else-if="state.kind === 'empty'"
    kind="empty"
    :title="t('airports.empty')"
  />

  <AirportDetail
    v-else-if="selected"
    v-model:tab="tab"
    :airport="selected"
    :aip-access="aipAccess"
    :messages="messages"
    @back="back"
  />

  <div v-else class="flex flex-col gap-4">
    <Field :label="t('airports.search')">
      <template #default="{ id, describedby }">
        <input
          :id="id"
          ref="searchInput"
          v-model="query"
          type="search"
          autocomplete="off"
          :placeholder="t('airports.search')"
          :aria-describedby="describedby"
          class="input"
        />
      </template>
    </Field>

    <section
      v-if="!query.trim() && quickPicks.length"
      :aria-labelledby="quickTitleId"
      class="flex flex-col gap-2"
    >
      <h2 :id="quickTitleId" class="text-xs font-medium text-muted">
        {{ t("airports.quick.title") }}
      </h2>
      <ul class="quick-list">
        <li v-for="pick in quickPicks" :key="pick.airport.icao">
          <button
            type="button"
            class="quick-row"
            :ref="(el) => setResultRef(pick.airport.icao, el as Element | null)"
            @click="show(pick.airport)"
          >
            <span class="text-xs text-muted">{{
              t(`airports.quick.${pick.role}`)
            }}</span>
            <span class="font-mono text-sm font-semibold text-ink">{{
              pick.airport.icao
            }}</span>
            <span class="truncate text-sm text-muted">{{
              pick.airport.name
            }}</span>
            <Icon name="chevronRight" class="size-4 text-faint" />
          </button>
        </li>
      </ul>
    </section>

    <p v-if="!query.trim()" class="text-sm text-muted" role="status">
      {{ t("airports.prompt", { count: String(airports.length) }) }}
    </p>

    <p v-else-if="!filtered.length" class="text-sm text-muted" role="status">
      {{ t("airports.none") }}
    </p>

    <p v-if="matchCount > filtered.length" class="text-xs text-faint">
      {{
        t("airports.truncated", {
          shown: String(filtered.length),
          total: String(matchCount),
        })
      }}
    </p>

    <!--
      选中一个机场就切到 AirportDetail（上面 v-else-if="selected"），这个列表和
      详情互斥 —— 走到这里 `selected` 必是 null，列表里不再需要一个「哪条被选
      中」的高亮态。返回列表时 `selected` 重置为 null，`query` 原样保留。

      每个按钮挂一个 `:ref`，`back()` 靠它把焦点还给刚才选中的那一行。
    -->
    <ul v-if="filtered.length" class="flex flex-col gap-2">
      <li v-for="airport in filtered" :key="airport.icao">
        <button
          type="button"
          class="card w-full p-3 text-left"
          :ref="(el) => setResultRef(airport.icao, el as Element | null)"
          @click="show(airport)"
        >
          <span class="flex items-baseline justify-between gap-3">
            <span class="font-mono text-base font-semibold text-ink">
              {{ airport.icao }}
            </span>
            <span v-if="airport.fir" class="font-mono text-xs text-muted">
              {{ airport.fir }}
            </span>
          </span>

          <span v-if="airport.name" class="mt-1 block text-sm text-muted">
            {{ airport.name }}
          </span>

          <span class="mt-1 flex flex-wrap gap-x-4 text-xs text-muted">
            <span v-if="airport.elev !== null">
              {{ t("airports.elev") }} {{ airport.elev }} ft
            </span>
            <span>{{ t("airports.stands") }} {{ airport.stands }}</span>
            <span class="font-mono">AIRAC {{ airport.airac }}</span>
          </span>
        </button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.quick-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-subtle);
  border-radius: 0.5rem;
  overflow: hidden;
}
.quick-list > li + li {
  border-top: 1px solid var(--border-subtle);
}
.quick-row {
  display: grid;
  grid-template-columns: 4rem 3.25rem minmax(0, 1fr) auto;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  min-height: 2.5rem;
  padding: 0.25rem 0.75rem;
  text-align: left;
  transition: background-color 120ms ease-out;
}
.quick-row:hover {
  background: var(--surface-sunken);
}
.quick-row:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--ring-brand);
}
</style>
