<script setup lang="ts">
/**
 * 模式条下面那一列按钮：航图三选一（HIGH / LOW / VFR）、专注、图层、3D、定位到我。
 *
 * 可见区够宽时（`.map-overlay` 容器 ≥ 30rem）每颗按钮图标下面写一个短名字，和模式条
 * 一样是带字的；窄了只剩图标，名字在 `aria-label` 和 `title`。
 *
 * 专注（`routeFocus`）：计划以外的航路网压淡，打开时顺带打开管制和天气。它和航图
 * 那一组挨着，都是「这张图画成什么样」。
 *
 * 图层按钮向右弹出静态那几层，分三组：导航（航路、导航台、大洋航迹）、空域（情报区、
 * 区域、进近、限制区）、地形（MORA）。哪一层没取到，就在那一层下面说，带重试；菜单
 * 关着时图层按钮挂一个警示点，失败不安静地藏在菜单里。实时和降水的失败在模式条上。
 *
 * 手机上 3D 收进图层菜单（「视图」一组）。「定位到我」只在自己连着线时出现。
 *
 * 只收已经翻好的字符串、只往外发事件。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { Icon } from "@jianyuelab-org/can-ui";
import type { LayerId } from "@/components/map/useLayerNotice";
import type { ChartLayerToggle } from "@/components/map/useChartLayers";
import type { EnrouteChart } from "@/lib/enrouteChart";
import { nextRadioIndex } from "@/lib/tabs";

export type LayerGroup = "navigation" | "airspace" | "terrain" | "view";

export interface MapToolbarText {
  /** 整列的名字（`role="group"`）。 */
  label: string;
  /** 图层按钮和菜单的名字，也是按钮上的短名字。 */
  layers: string;
  /** 带 `{layer}`。 */
  layerFailed: string;
  retry: string;
  view3d: string;
  /** 「定位到我的飞机」，后面接呼号。 */
  locate: string;
  /** 按钮上的短名字。 */
  locateShort: string;
  /** 航图按钮上的短名。 */
  high: string;
  low: string;
  vfr: string;
  /** 三张航图的全名，读屏和 title 用。 */
  chartHigh: string;
  chartLow: string;
  chartVfr: string;
  /** 航图那一组的名字。 */
  chart: string;
  /** 专注航路：按钮的名字、按钮上的短名字、title 里的那句说明。 */
  focus: string;
  focusShort: string;
  focusHint: string;
  /** 图层菜单里的分组名。 */
  groups: Record<LayerGroup, string>;
}

const props = defineProps<{
  labels: Record<ChartLayerToggle | "ground", string>;
  on: Record<ChartLayerToggle, boolean>;
  /** 当前航图：管航路、航路点和禁区一族画哪些。 */
  chart: EnrouteChart;
  routeFocus: boolean;
  busy: { airways: boolean; other: boolean };
  /** 没取到的那几层（全部；这里只认静态那几层）。 */
  failures: readonly LayerId[];
  /** 地图此刻倾斜着。 */
  view3d: boolean;
  /** 自己连着线时才有。 */
  own: { callsign: string } | null;
  phone: boolean;
  text: MapToolbarText;
}>();

const emit = defineEmits<{
  toggle: [ChartLayerToggle];
  chart: [EnrouteChart];
  focus: [];
  retry: [LayerId];
  view3d: [];
  locate: [];
}>();

/** 菜单里的分组和顺序。 */
const GROUPS: {
  id: Exclude<LayerGroup, "view">;
  layers: ChartLayerToggle[];
}[] = [
  { id: "navigation", layers: ["airways", "navaids", "oceanic"] },
  { id: "airspace", layers: ["firs", "ctr", "app", "restricted"] },
  { id: "terrain", layers: ["mora"] },
];

const open = ref(false);
const root = ref<HTMLElement | null>(null);
const trigger = ref<HTMLButtonElement | null>(null);
const flyout = ref<HTMLElement | null>(null);

/** 图层菜单那一侧没取到的：静态几层，加 VFR 的地面底图。 */
const staticFailures = computed(() =>
  props.failures.filter(
    (f): f is ChartLayerToggle | "ground" => f !== "live" && f !== "weather",
  ),
);

/** 图层按钮的名字。有层没取到时把那几句接在后面，菜单关着也读得到。 */
const layersName = computed(() =>
  [
    props.text.layers,
    ...staticFailures.value.map((id) =>
      props.text.layerFailed.replace("{layer}", props.labels[id]),
    ),
  ].join(" · "),
);

const CHARTS: readonly EnrouteChart[] = ["high", "low", "vfr"];

function chartTitle(c: EnrouteChart): string {
  if (c === "high") return props.text.chartHigh;
  if (c === "low") return props.text.chartLow;
  return props.text.chartVfr;
}

function chartShort(c: EnrouteChart): string {
  if (c === "high") return props.text.high;
  if (c === "low") return props.text.low;
  return props.text.vfr;
}

/** 单选组：方向键直接选中并把焦点挪过去（roving tabindex）。 */
async function onChartKey(event: KeyboardEvent) {
  const next = nextRadioIndex(
    event.key,
    CHARTS.indexOf(props.chart),
    CHARTS.length,
  );
  if (next === null) return;
  event.preventDefault();
  // currentTarget 在事件派发完就变成 null，要在 await 之前取下来
  const group = event.currentTarget as HTMLElement;
  emit("chart", CHARTS[next]);
  await nextTick();
  group.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
}

const locateName = computed(() =>
  props.own ? `${props.text.locate} ${props.own.callsign}` : props.text.locate,
);

function isBusy(id: ChartLayerToggle): boolean {
  return id === "airways" ? props.busy.airways : props.busy.other;
}

/**
 * 打开时焦点落到第一个能按的开关上；Esc 关掉时回到按钮（见 onKeydown）。菜单不越过
 * 可见区底边：手机上那是抽屉的上沿，越过去的那几层按不到。放不下就在菜单里滚。
 */
async function toggleFlyout() {
  open.value = !open.value;
  if (!open.value) return;
  await nextTick();
  const el = flyout.value;
  if (!el) return;
  const bottom = el.closest(".map-overlay")?.getBoundingClientRect().bottom;
  el.style.maxHeight =
    bottom === undefined
      ? ""
      : `${Math.max(0, bottom - el.getBoundingClientRect().top - 8)}px`;
  el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
}

function onDocumentClick(event: MouseEvent) {
  if (!root.value?.contains(event.target as Node)) open.value = false;
}

/** 只管焦点在工具栏里的 Esc：列表、查看器各有自己的 Esc。 */
function onKeydown(event: KeyboardEvent) {
  if (
    event.key !== "Escape" ||
    !open.value ||
    !root.value?.contains(document.activeElement)
  )
    return;
  open.value = false;
  trigger.value?.focus();
}

/** 焦点离开工具栏（Tab 出去）就收起菜单。 */
function onFocusout(event: FocusEvent) {
  const next = event.relatedTarget as Node | null;
  if (open.value && next && !root.value?.contains(next)) open.value = false;
}

onMounted(() => {
  document.addEventListener("click", onDocumentClick);
  document.addEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => {
  document.removeEventListener("click", onDocumentClick);
  document.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <div
    ref="root"
    class="map-toolbar glass"
    role="group"
    :aria-label="text.label"
    @focusout="onFocusout"
  >
    <!-- 航图三选一。航路关着也管禁区一族和地面底图，所以一直在。 -->
    <div
      class="map-tool-charts"
      role="radiogroup"
      :aria-label="text.chart"
      @keydown="onChartKey"
    >
      <button
        v-for="c in CHARTS"
        :key="c"
        type="button"
        role="radio"
        class="map-tool-btn map-tool-chart"
        :class="{ 'is-on': chart === c }"
        :aria-checked="chart === c"
        :tabindex="chart === c ? 0 : -1"
        :aria-label="chartTitle(c)"
        :title="chartTitle(c)"
        @click="emit('chart', c)"
      >
        <span>{{ chartShort(c) }}</span>
        <span v-if="c !== 'vfr'">IFR</span>
      </button>
    </div>

    <!-- 专注航路：计划以外的航路网压淡。 -->
    <button
      type="button"
      class="map-tool-btn"
      :class="routeFocus ? 'is-on' : ''"
      :aria-pressed="routeFocus"
      :aria-label="text.focus"
      :title="text.focusHint"
      data-tool="focus"
      @click="emit('focus')"
    >
      <Icon name="funnel" class="size-5" />
      <span v-if="!phone" class="map-tool-label" aria-hidden="true">{{
        text.focusShort
      }}</span>
    </button>

    <div class="map-tool-wrap">
      <button
        ref="trigger"
        type="button"
        class="map-tool-btn"
        :class="open ? 'is-on' : ''"
        :aria-expanded="open"
        aria-controls="map-layer-flyout"
        :aria-label="layersName"
        :title="layersName"
        data-tool="layers"
        @click="toggleFlyout"
      >
        <Icon name="squaresPlus" class="size-5" />
        <span v-if="!phone" class="map-tool-label" aria-hidden="true">{{
          text.layers
        }}</span>
        <span
          v-if="staticFailures.length"
          class="map-tool-alert"
          aria-hidden="true"
        />
      </button>
      <!-- v-show 而不是 v-if：aria-controls 要指得到一个真实的元素。 -->
      <div
        v-show="open"
        id="map-layer-flyout"
        ref="flyout"
        class="map-layer-flyout glass"
        role="group"
        :aria-label="text.layers"
      >
        <div
          v-for="g in GROUPS"
          :key="g.id"
          class="map-layer-group"
          role="group"
          :aria-labelledby="`map-layer-group-${g.id}`"
        >
          <p :id="`map-layer-group-${g.id}`" class="map-layer-group-label">
            {{ text.groups[g.id] }}
          </p>
          <template v-for="id in g.layers" :key="id">
            <button
              type="button"
              class="map-layer-btn"
              :class="on[id] ? 'is-on' : ''"
              :aria-pressed="on[id]"
              :disabled="isBusy(id)"
              :data-layer="id"
              @click="emit('toggle', id)"
            >
              <span class="map-layer-name">{{ labels[id] }}</span>
              <span class="map-switch" aria-hidden="true" />
            </button>
            <div
              v-if="staticFailures.includes(id)"
              class="map-layer-failure"
              role="status"
            >
              <span>{{ text.layerFailed.replace("{layer}", labels[id]) }}</span>
              <button
                type="button"
                class="link shrink-0"
                @click="emit('retry', id)"
              >
                {{ text.retry }}
              </button>
            </div>
          </template>
        </div>
        <!-- 地面底图不在任何一组里（没有开关，跟着 VFR 图走），没取到时单独挂一行。 -->
        <div
          v-if="staticFailures.includes('ground')"
          class="map-layer-failure"
          role="status"
        >
          <span>{{ text.layerFailed.replace("{layer}", labels.ground) }}</span>
          <button
            type="button"
            class="link shrink-0"
            @click="emit('retry', 'ground')"
          >
            {{ text.retry }}
          </button>
        </div>
        <!-- 手机上 3D 在这里，不占工具栏的一格。 -->
        <div
          v-if="phone"
          class="map-layer-group"
          role="group"
          aria-labelledby="map-layer-group-view"
        >
          <p id="map-layer-group-view" class="map-layer-group-label">
            {{ text.groups.view }}
          </p>
          <button
            type="button"
            class="map-layer-btn"
            :class="view3d ? 'is-on' : ''"
            :aria-pressed="view3d"
            @click="emit('view3d')"
          >
            <span class="map-layer-name">{{ text.view3d }}</span>
            <span class="map-switch" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>

    <!-- 倾斜视角：空域立体块、航线高度剖面、机组高度柱。手势倾斜也会让它亮起来。 -->
    <button
      v-if="!phone"
      type="button"
      class="map-tool-btn"
      :class="view3d ? 'is-on' : ''"
      :aria-pressed="view3d"
      :title="text.view3d"
      @click="emit('view3d')"
    >
      <span class="text-xs font-semibold">{{ text.view3d }}</span>
    </button>

    <!-- 只在自己真的连着线时出现；按下去没反应的按钮比没有更让人怀疑。 -->
    <button
      v-if="own"
      type="button"
      class="map-tool-btn"
      :aria-label="locateName"
      :title="locateName"
      data-tool="locate"
      @click="emit('locate')"
    >
      <Icon name="viewfinderCircle" class="size-5" />
      <span v-if="!phone" class="map-tool-label" aria-hidden="true">{{
        text.locateShort
      }}</span>
    </button>
  </div>
</template>
