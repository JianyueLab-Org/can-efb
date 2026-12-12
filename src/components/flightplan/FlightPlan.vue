<script setup lang="ts">
/**
 * 飞行计划页的容器：读、交、撤、导入、锁定，和那一条横幅。
 *
 * 字段、状态行、SimBrief 按钮各是一个子组件（PlanForm、PlanStatusBar、
 * SimbriefImport）；**请求只在这里发**，子组件只报事件。这样「提交之后回读失败不
 * 能盖掉已提交」「409 锁定只能靠重新检查解开」这些跨越几块界面的规则只有一处。
 *
 * 另外把正在填的航路画到地图上（`preview*`）。那是**预览**，不是校验：画不出来的
 * 原因写在航路那一格的说明里，交得上交不上仍然只由 can-api 的 422 决定。
 *
 * 飞行计划：读、填、交、撤。
 *
 * 这一页是整个 EFB 里唯一会**写**东西的地方，所以 can-api 那三个失败分支都得
 * 在界面上有对应的样子，不能都塌成一句「保存失败」：
 *
 * - **422 validation** 带着逐字段的 `fields`，直接落到那个输入框下面。can-api
 *   的校验是权威，前端不重写一遍规则 —— 抄一份正则在这里，两边迟早会分叉，而
 *   分叉的方向一定是前端放行了后端拒绝的东西。
 * - **409 tracked** 是「这架飞机的雷达标牌正被某位管制员占着」。此时计划归他
 *   改，表单要整个锁上并说清是谁 —— can-fsd 在推送**之前**就判掉了，所以数据
 *   库里什么都没留下，重试也没用。
 * - **409 callsignInUse** 是别人正用这个呼号连着。它不锁表单（改个呼号就能交），
 *   文案走 `common.apiError.callsignInUse`，见 `describeFailure`。
 *
 * SimBrief 是**导入到表单**，不是直接提交。can-api 那边的注释写得很清楚：直接
 * 提交等于把一份成员自己没看过的计划推到全网管制员面前。
 */
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import { api, describeFailure } from "@/lib/canApi";
import { createTranslator } from "@/lib/i18n";
import {
  announcePlanChanged,
  publishToMap,
  showPlanOnMap,
  type MapPoint,
} from "@/lib/mapBus";
import { takeDraft } from "@/lib/planDraft";
import {
  blankPlan,
  fillPlan,
  planDiff,
  replacesFiled,
  type Plan,
  type StoredPlan,
} from "@/lib/flightPlan";
import { latestOnly } from "@/lib/latestOnly";
import { previewKey, resolveRoute, shouldPreview } from "@/lib/routePreview";
import type { RequestState } from "@/lib/requestState";
import { Icon } from "@jianyuelab-org/can-ui";
import PanelSection from "@/components/ui/PanelSection.vue";
import SimbriefImport from "./SimbriefImport.vue";
import PlanStatusBar from "./PlanStatusBar.vue";
import PlanDraftDiff from "./PlanDraftDiff.vue";
import PlanForm from "./PlanForm.vue";
import ProcedurePicker from "@/components/ProcedurePicker.vue";
import { applySelection } from "@/lib/planProcedures";
import {
  PROCEDURES_CHANGED_EVENT,
  readSelection,
} from "@/lib/procedureSelection";

const props = defineProps<{ messages: Record<string, unknown> }>();
const t = createTranslator(props.messages);

const form = reactive<Plan>(blankPlan());
const fieldErrors = ref<Record<string, string>>({});

const loading = ref(true);
const saving = ref(false);
const deleting = ref(false);

/**
 * 页面已经卸载（导航去了别处）。`file()` / `remove()` 都在 `await api(...)`
 * 之后接着写地图和自己的 state —— 请求还在路上时切到 /airports，回来的这两下会
 * 把 /airports 页面刚画上去的标注和焦点整个抹掉（mapBus 没有卸载概念，谁发消息
 * 地图就听谁的）。卸载之后不再碰地图、也不再写这些 ref，见文件末尾的
 * onBeforeUnmount。
 */
const disposed = ref(false);

/** 已存在的计划；null 表示这名成员现在没有计划 —— **前提是读到了**，见 loadFailed。 */
const stored = ref<StoredPlan | null>(null);

/**
 * 计划**没读到**，和**没有计划**，是两件事 —— 和 Dashboard 的 `planFailed` 同
 * 一个判断。
 *
 * 以前读取失败只在横幅里放一句错误，`stored` 留在 null，于是状态行写着「当前没
 * 有已提交的飞行计划」、按钮写着「提交计划」、撤销按钮消失 —— 整个界面在告诉他
 * 没有计划。而他可能有：此时再交一份，就是拿一张空白表单**覆盖掉**他没看到的那
 * 份。所以没读到之前表单整个锁着，状态行说清楚是没读到，并给一个重读的按钮。
 *
 * 状态走状态行而不是顶部横幅：提交成功之后会重读一次，那次重读失败**不能**盖掉
 * 「已提交」—— 提交确实成功了，只是回读没成。两件事各占一个位置。
 */
const loadFailed = ref(false);

/** 顶部那条横幅：成功、失败、或者被管制员锁住。 */
const notice = ref<{ kind: "ok" | "error" | "locked"; text: string } | null>(
  null,
);
/** 被锁时占着标牌的管制员，锁定态下表单整个禁用。 */
const lockedBy = ref<string | null>(null);
/** SimBrief 导入进行中（SimbriefImport 的 `busy`）。途中表单锁着，见那边的注释。 */
const importing = ref(false);

/** 422 之后焦点去哪：第一个标红的格子（PlanForm），没有就是横幅。 */
const planForm = ref<InstanceType<typeof PlanForm> | null>(null);
const noticeEl = ref<HTMLElement | null>(null);

const disabled = computed(
  () =>
    loading.value ||
    saving.value ||
    deleting.value ||
    importing.value ||
    loadFailed.value ||
    !!lockedBy.value,
);

/**
 * 读当前计划。`fillForm` 为假时只刷新状态行、不动表单 —— 重新检查锁定时用，见
 * `recheck()`。
 */
async function load(fillForm = true) {
  loading.value = true;
  const result = await api<StoredPlan | null>("/api/v1/pilot/flightplan");
  // 同 file()/remove()：请求还在路上时可能已经导航走了，回来的这些不再写
  // loading/loadFailed/stored，也不再 fillPlan/applyDraft —— onMounted 里的
  // void load() 和 recheck() 都会走到这里。
  if (disposed.value) return;
  loading.value = false;

  if (!result.ok) {
    // 不写横幅，见 loadFailed 的注释。草稿也不在这时取出来：它会留到重读成功。
    loadFailed.value = true;
    return;
  }
  loadFailed.value = false;
  stored.value = result.data ?? null;
  if (!fillForm) return;
  if (result.data) fillPlan(form, result.data);

  applyDraft();
}

/**
 * 锁定之后的「重新检查」。
 *
 * **锁是读不出来的。** can-api 的 GET 不带标牌信息；datafeed 里有 `tracked_by`，
 * 但那要按 CID 找自己那架飞机（按呼号找会认错人，见 `lib/datafeed.ts` 的
 * `ownPilot`），而这个岛屿拿不到 CID。所以以前 409 一旦把 `lockedBy` 写上，就再
 * 没有东西能把它清掉，表单一直锁到刷新整页。
 *
 * 这里做的是：重读一次计划（管制员可能已经改过，状态行要跟上），然后**解锁**。
 * 解锁不等于判定没人占着 —— 真正的判定仍然是提交时那个 409，它在推送**之前**就
 * 判掉，数据库里什么都不留，所以再撞一次也没有代价，撞上了就重新锁上。
 *
 * **不重填表单**：里面是他被 409 挡回来的那份修改，正是他解锁之后要再交的东西。
 * 也不替他重交 —— 标牌还在不在，由他自己按下提交去问。
 */
async function recheck() {
  await load(false);
  if (loadFailed.value) return;
  lockedBy.value = null;
  notice.value = { kind: "ok", text: t("flightplan.notice.rechecked") };
}

/**
 * 航路生成页交过来的那条航路。
 *
 * **只填空着的字段**，这是整件事的关键。跑在 `load()` **之后**，所以此时表单里
 * 已经是这名成员现有的计划 —— 一条从别的页面带过来的航路串静默覆盖掉已经交上去
 * 的计划，是这里唯一真正危险的失败方式：它没有报错，而人要到起飞前才发现航路不
 * 是自己填的那条。
 *
 * 锁定态（管制员占着标牌）也不填。**注意这道判断在这里其实还不成立** —— 锁只有
 * 在写入撞上 409 时才知道，读取时看不出来。留着是因为它是对的，而不是因为它此刻
 * 拦得住什么：真正的防线是提交时那个 409。
 *
 * 填了什么、以及那条航路是**汇编发布的还是算出来的**，都在横幅里说出来 —— 进了
 * 输入框之后这个区别就再也看不出来了。
 */
function applyDraft() {
  const draft = takeDraft();
  if (!draft || lockedBy.value) return;

  const filled: string[] = [];
  if (!form.route.trim()) {
    form.route = draft.route;
    filled.push(t("flightplan.draft.fields.route"));
  }
  if (!form.departure.trim() && draft.departure) {
    form.departure = draft.departure;
    filled.push(t("flightplan.draft.fields.departure"));
  }
  if (!form.arrival.trim() && draft.arrival) {
    form.arrival = draft.arrival;
    filled.push(t("flightplan.draft.fields.arrival"));
  }

  // 什么都没填时不要再跟一句「这条航路是……」—— 那时并没有一条航路被填进来，
  // 说它的来历只会让人以为表单里的内容变了。
  if (!filled.length) {
    notice.value = { kind: "ok", text: t("flightplan.draft.kept") };
    return;
  }

  const origin =
    draft.source === "published"
      ? t("flightplan.draft.published")
      : t("flightplan.draft.computed");

  notice.value = {
    kind: "ok",
    text: `${t("flightplan.draft.filled")}${filled.join("、")}。${origin}`,
  };
}

async function file() {
  if (saving.value) return;
  saving.value = true;
  notice.value = null;
  fieldErrors.value = {};

  const result = await api<StoredPlan>("/api/v1/pilot/flightplan", {
    method: "POST",
    body: JSON.stringify({ ...form }),
  });
  // 等回来这段时间可能已经导航去了别处（比如 /airports）。下面这些都是「这一份
  // 计划现在的状态」——不再是当前页面时不要再写它，也不要再发 showPlanOnMap 之
  // 类的 mapBus 消息去抢别的页面已经画在地图上的东西。
  if (disposed.value) return;
  saving.value = false;

  if (result.ok) {
    // 先换成刚交上去的这份：回读之前横幅和按钮就不再拿旧计划来比。
    if (result.data) stored.value = result.data;
    notice.value = { kind: "ok", text: t("flightplan.notice.filed") };
    announcePlanChanged();
    returnMapToPlan();
    // 回读失败只落在状态行，不碰这条横幅 —— 见 loadFailed。
    void load();
    return;
  }

  if (result.status === 422 && result.fields) {
    fieldErrors.value = result.fields;
    notice.value = { kind: "error", text: t("flightplan.notice.invalid") };
    // 人在面板底部的提交按钮上，摘要在顶上：焦点留在被锁过的按钮上会掉到 <body>。
    // 等 fieldset 解锁、错误渲染出来，再把焦点放到第一个标红的格子；一格都对不上
    // （can-api 报了表单没有的字段）就放到摘要上。
    await nextTick();
    if (disposed.value) return;
    if (!planForm.value?.focusFirstInvalid()) noticeEl.value?.focus();
    return;
  }
  if (result.error === "tracked") {
    lockedBy.value = result.controller ?? "—";
    notice.value = {
      kind: "locked",
      text: t("flightplan.notice.tracked", { controller: lockedBy.value }),
    };
    return;
  }
  notice.value = { kind: "error", text: describeFailure(t, result) };
}

async function remove() {
  if (deleting.value) return;
  // 原生 confirm 会冻住整个页面直到有人点掉它，在这里是可以接受的：撤销计划是
  // 不可逆的，而这一页没有别的地方能承载「你确定吗」而不打断填表。
  if (!window.confirm(t("flightplan.confirmDelete"))) return;

  deleting.value = true;
  notice.value = null;
  const result = await api("/api/v1/pilot/flightplan", { method: "DELETE" });
  // 同 file()：撤销请求还在路上时可能已经导航走了，回来的这些不再写、也不再动
  // 地图。
  if (disposed.value) return;
  deleting.value = false;

  if (!result.ok) {
    if (result.error === "tracked") {
      lockedBy.value = result.controller ?? "—";
      notice.value = {
        kind: "locked",
        text: t("flightplan.notice.tracked", { controller: lockedBy.value }),
      };
      return;
    }
    notice.value = { kind: "error", text: describeFailure(t, result) };
    return;
  }
  stored.value = null;
  fillPlan(form, blankPlan());
  notice.value = { kind: "ok", text: t("flightplan.notice.deleted") };
  announcePlanChanged();
  returnMapToPlan();
}

/**
 * 表单和已提交的那份哪几格不同。没读到计划时不比：那时不知道网上挂着什么，「不同」
 * 「相同」都说不出口（表单本来也锁着）。
 */
const draftChanges = computed(() =>
  stored.value && !loadFailed.value ? planDiff(stored.value, form) : [],
);

/** 放弃草稿：表单回到已提交的那份，地图也回到它。是 SimBrief 导入的撤销。 */
function discardDraft() {
  if (!stored.value) return;
  fillPlan(form, stored.value);
  fieldErrors.value = {};
  notice.value = { kind: "ok", text: t("flightplan.notice.discarded") };
  returnMapToPlan();
}

function onImported(plan: Plan) {
  fillPlan(form, plan);
  fieldErrors.value = {};
  // 导入完**不自动提交** —— 见 SimbriefImport。
  notice.value = { kind: "ok", text: t("flightplan.notice.imported") };
}

function onImportFailed(text: string) {
  notice.value = { kind: "error", text };
}

function onImportBusy(busy: boolean) {
  importing.value = busy;
  // 开始导入时撤掉旧横幅，和提交、撤销一样：上一次的结果留着会被当成这一次的。
  if (busy) notice.value = null;
}

/**
 * 换了呼号或机场时按钮说「用 X 替换已提交的计划」：交上去的是另一班，不是改一改。
 * 仍然一下就交，不再弹确认 —— 上面那条差异就是确认。呼号空着时照旧，反正 422。
 */
const submitLabel = computed(() => {
  if (saving.value) return t("flightplan.actions.filing");
  const callsign = form.callsign.trim().toUpperCase();
  if (callsign && replacesFiled(draftChanges.value))
    return t("flightplan.actions.replace", { callsign });
  // 没读到时说「更新」而不是「提交」：不替他假设没有计划。按钮此时本来也锁着。
  return stored.value || loadFailed.value
    ? t("flightplan.actions.refile")
    : t("flightplan.actions.file");
});

/* ---- 航路预览 ---- */

const preview = ref<RequestState<MapPoint[]> | null>(null);
/** 已经推给地图的那一份。null＝还没推过，地图上仍是已提交的计划。 */
let previewedKey: string | null = null;
let previewTimer: ReturnType<typeof setTimeout> | undefined;
/** 解析请求只认最后一个，见 `lib/latestOnly.ts`。 */
const previewRequest = latestOnly();

function storedKey(): string | null {
  const s = stored.value;
  return s ? previewKey(s.departure, s.arrival, s.route) : null;
}

/**
 * 交了或撤了之后，把地图交还给已提交的计划。
 *
 * 光发 `announcePlanChanged()` 不够：预览推过一次之后地图记着「面板接管了」
 * （useRouteLayer 的 `panelPublished`），计划变了它也不重画 —— 图上会一直是那条标着
 * 「正在填写」的线，而它其实已经交上去了（或者已经撤了）。`showPlanOnMap()` 清掉那
 * 个状态再重读；`previewedKey` 回到 null，和刚打开页面一样，框里就是已提交的那份
 * 时不再重画一遍。
 */
function returnMapToPlan() {
  clearTimeout(previewTimer);
  previewRequest.cancel();
  previewedKey = null;
  preview.value = null;
  showPlanOnMap();
}

async function runPreview() {
  // 先撤掉路上那个，再决定这次画不画：下面三条提前返回都不再要它的回答，放着不管
  // 它晚到时会把框里已经没有的那条线画上地图。
  previewRequest.cancel();
  const { departure, arrival, route } = form;
  if (!shouldPreview(departure, arrival, route)) {
    // 填得还不够画。以前推过的那条已经不是框里的这条了，撤掉。撤掉之后记成空串
    // 而不是 null：地图上已经没有已提交的那份了，下次框里回到那份也要重新画。
    if (previewedKey !== null) {
      publishToMap({});
      previewedKey = "";
    }
    preview.value = null;
    return;
  }
  const baseKey = previewKey(departure, arrival, route);
  // 选的跑道和程序也决定画法，一起算进键里。
  const selection = readSelection(departure, arrival);
  const key = `${baseKey}|${JSON.stringify(selection)}`;
  if (key === previewedKey) return;
  // 框里就是已提交的那份：交还给地图自己画的计划，不再标「预览草稿」。刚打开页面时
  // 地图本来就画着它（挂载时发过 showPlanOnMap），不必再问一遍。选择变了地图自己会重画。
  if (baseKey === storedKey()) {
    if (previewedKey !== null) returnMapToPlan();
    return;
  }

  const signal = previewRequest.next();
  const state = await resolveRoute(departure, arrival, route, signal);
  if (signal.aborted) return;

  const points =
    state.kind === "data"
      ? await applySelection(state.data, departure, arrival, selection)
      : [];
  if (signal.aborted || disposed.value) return;

  previewedKey = key;
  preview.value = state;
  if (state.kind === "data") {
    publishToMap({
      points,
      // 有已提交的计划时，走到这里的就是一份和它不同的草稿（相同的在上面交还了）：
      // 地图角上要说清楚图上这条还没交上去。
      label: t(
        stored.value
          ? "flightplan.preview.draftLabel"
          : "flightplan.preview.label",
        {
          from: departure.trim().toUpperCase(),
          to: arrival.trim().toUpperCase(),
        },
      ),
    });
  } else {
    // 画不出来就一条都不画：留着上一条，图上那条就不是框里这条了。
    publishToMap({});
  }
}

watch(
  () => [form.departure, form.arrival, form.route],
  () => {
    clearTimeout(previewTimer);
    // 框里一变，路上那个的回答就已经不是框里这条了 —— 不等防抖结束再撤。
    previewRequest.cancel();
    previewTimer = setTimeout(() => void runPreview(), 600);
  },
);

const previewNote = computed(() => {
  switch (preview.value?.kind) {
    case "forbidden":
      return t("flightplan.preview.forbidden");
    case "error":
      return t("flightplan.preview.failed");
    case "empty":
      return t("flightplan.preview.empty");
    default:
      return "";
  }
});

/** 选的跑道和程序变了：正在预览时按新的重画。没在预览时地图画的是已提交的计划，它自己会跟。 */
function onProceduresChanged() {
  if (!previewedKey) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => void runPreview(), 0);
}

onMounted(() => {
  window.addEventListener(PROCEDURES_CHANGED_EVENT, onProceduresChanged);
  // 别的页面（航路、机场）可能刚往地图上推过东西。不先把地图拉回已提交的计划，
  // 下面「框里就是已提交那份就不重画」的跳过就不成立：图上会是一条不相干的线。
  showPlanOnMap();
  void load();
});
onBeforeUnmount(() => {
  window.removeEventListener(PROCEDURES_CHANGED_EVENT, onProceduresChanged);
  disposed.value = true;
  clearTimeout(previewTimer);
  previewRequest.cancel();
});
</script>

<template>
  <div class="space-y-6">
    <!-- 横幅 -->
    <div
      v-if="notice"
      ref="noticeEl"
      :class="[
        'flex items-start gap-2.5 rounded-card border px-4 py-3 text-sm',
        notice.kind === 'ok'
          ? 'border-subtle bg-success-bg text-success-fg'
          : notice.kind === 'locked'
            ? 'border-subtle bg-warning-bg text-warning-fg'
            : 'border-subtle bg-danger-bg text-danger-fg',
      ]"
      :role="notice.kind === 'ok' ? 'status' : 'alert'"
      tabindex="-1"
    >
      <Icon
        :name="
          notice.kind === 'ok'
            ? 'checkCircle'
            : notice.kind === 'locked'
              ? 'shieldCheck'
              : 'exclamationTriangle'
        "
        class="mt-px size-4 shrink-0"
      />
      <span class="min-w-0 flex-1">{{ notice.text }}</span>
      <!-- 锁定只能靠这里解开，见 recheck()。 -->
      <button
        v-if="notice.kind === 'locked' && lockedBy"
        type="button"
        class="btn btn-secondary shrink-0"
        :disabled="loading"
        @click="recheck"
      >
        {{ t("flightplan.actions.recheck") }}
      </button>
    </div>

    <PlanStatusBar
      :messages="messages"
      :loading="loading"
      :load-failed="loadFailed"
      :stored="stored"
      :disabled="disabled"
      @reload="load()"
      @delete="remove"
    />

    <PanelSection :title="t('flightplan.sections.simbrief')">
      <SimbriefImport
        :messages="messages"
        :disabled="disabled"
        @imported="onImported"
        @failed="onImportFailed"
        @busy="onImportBusy"
      />
    </PanelSection>

    <!-- 草稿和已提交的不同：提交之前最后一眼。在表单顶上，导入完就看得到。 -->
    <PlanDraftDiff
      v-if="draftChanges.length"
      :messages="messages"
      :changes="draftChanges"
      :disabled="disabled"
      @discard="discardDraft"
    />

    <PlanForm
      ref="planForm"
      v-model:form="form"
      :messages="messages"
      :errors="fieldErrors"
      :disabled="disabled"
      :submit-label="submitLabel"
      :preview-note="previewNote"
      @submit="file"
    />

    <!-- 跑道与程序。改 SID/STAR 会改写上面的航路串；选择存在本机，地图按它画。 -->
    <ProcedurePicker
      :messages="messages"
      :departure="form.departure"
      :arrival="form.arrival"
      :route="form.route"
      :disabled="disabled"
      @update:route="form.route = $event"
    />
  </div>
</template>
