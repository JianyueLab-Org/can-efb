<script setup lang="ts">
/**
 * 航路生成：给两个机场，问 can-db「该怎么飞」。
 *
 * 和同一页上的**航路展开**是两件事，都保留：展开是「我已经有一条航路字符串，把它
 * 变成点」（can-api），生成是「我还没有航路，给我一条」（can-db）。
 *
 * **规划逻辑一行都不在这里。** 它在 can-db 的 `internal/aip/route.go` —— 那是关于
 * 那批数据的规则，不是渲染。这个组件只负责问、显示、以及把结果推给地图。
 *
 * 有三样东西是**必须显示、不能省成好看**的，can-db 的注释里逐条写了为什么：
 *
 * 1. **`source`：汇编发布的走法 vs 我们算出来的最短路径。** 这两者不是同一种答
 *    案。10,367 对城市有已发布的走法，其余都是算的 —— 读的人必须一眼分得清自己
 *    拿到的是哪一种。
 * 2. **`levelBelowMtca`：请求的巡航高度低于全程最低超障高度。** 这是安全提示，
 *    不是一个样式。
 * 3. **`notes`：规划器每一次降级的记录。** 一条悄悄从附近某个航路点切进网络的航
 *    路，和一条走已发布 SID 出去的，在图上长得一模一样 —— 而对要拿去填计划的人
 *    来说差别很大。
 *
 * 限制和空域**只摆原文，不做判断**：它们的生效时间是散文（「byNOTAM」「每日
 * 0700-0830」），一个自作主张读懂了的规划器比一个把原文摆出来的危险得多。
 */
import { computed, onMounted, ref, useId } from "vue";
import { createTranslator } from "@/lib/i18n";
import { levelInputFt } from "@/lib/levelInput";
import { loadFlightPlan } from "@/lib/planStore";
import { publishToMap } from "@/lib/mapBus";
import { saveDraft } from "@/lib/planDraft";
import { isForbiddenStatus } from "@/lib/requestState";
import {
  planEnroutePoints,
  planRoute,
  planToMapPoints,
  RoutePlanError,
  type RoutePlan,
} from "@/lib/routePlan";
import ProcedurePicker from "@/components/ProcedurePicker.vue";
import StateCard from "@/components/ui/StateCard.vue";

const props = defineProps<{
  messages: Record<string, unknown>;
}>();
const t = createTranslator(props.messages);

const from = ref("");
const to = ref("");
const level = ref("");
/** 交给 can-db 的英尺。框里写的是高度层，见 lib/levelInput.ts。 */
const levelFt = computed(() => levelInputFt(level.value));

/**
 * 三个框都空着时，用已提交的计划填上：多数人生成的就是自己那份计划的航路。读不到计划
 * 或没有计划就留空 —— 留空是框的本来样子，不是在说「你没有计划」。人先动了框就不填。
 */
onMounted(async () => {
  const result = await loadFlightPlan<{
    departure: string;
    arrival: string;
    cruisingAltitude: string;
  }>();
  if (!result.ok || !result.data) return;
  if (from.value || to.value || level.value) return;
  from.value = result.data.departure ?? "";
  to.value = result.data.arrival ?? "";
  level.value = result.data.cruisingAltitude ?? "";
});
const levelHintId = useId();
/*
 * 「显示受限汇编」以前是这里的一个勾选框，只管航路生成。现在是全站一个开关，在
 * 设置页，所有 can-db 请求一起跟着走（lib/naip.ts）—— 只排掉航路里的 NAIP、图上却
 * 照样画着它，给出去的就是一份自相矛盾的东西。
 */

const busy = ref(false);
const plan = ref<RoutePlan | null>(null);
/** 上一次生成没出结果的原因。null＝还没生成过，或者生成出来了。 */
const outcome = ref<
  | { kind: "input"; text: string }
  | { kind: "forbidden" }
  | { kind: "empty" }
  | { kind: "error" }
  | null
>(null);

/**
 * 可以填的那串航路。
 *
 * **和 `plan.route` 分开一个 ref**，`plan` 保持规划器给的原样。空串表示还没改过。
 * 选择器以当前这串为底改写，首尾记号是不是程序名按机场真有的程序名判断。
 */
const route = ref("");
const enroute = computed(() =>
  plan.value ? planEnroutePoints(plan.value) : [],
);
const departurePoint = computed(() =>
  plan.value
    ? {
        ident: plan.value.from,
        lat: plan.value.fromLat,
        lon: plan.value.fromLon,
        kind: "airport",
      }
    : null,
);
const arrivalPoint = computed(() =>
  plan.value
    ? {
        ident: plan.value.to,
        lat: plan.value.toLat,
        lon: plan.value.toLon,
        kind: "airport",
      }
    : null,
);

async function generate() {
  const a = from.value.trim().toUpperCase();
  const b = to.value.trim().toUpperCase();
  if (!a || !b || levelFt.value === "invalid") return;
  const ft = levelFt.value ?? undefined;

  busy.value = true;
  outcome.value = null;
  plan.value = null;

  try {
    const result = await planRoute(a, b, ft);
    plan.value = result;
    route.value = result.route;
    publishToMap({
      points: planToMapPoints(result),
      label: `${result.from} → ${result.to}`,
      // 高度框换算成英尺（lib/levelInput.ts）；留空就没有剖面。
      cruiseFt: ft,
    });
  } catch (e) {
    // 四种答案，不合并成一句「失败」：400 是改输入；404 是这对机场在这个高度上没有
    // 走法，改输入也没用；401/403 是权限，向分区申请；剩下的才是真的失败，可以重试。
    const status = e instanceof RoutePlanError ? e.status : 0;
    if (isForbiddenStatus(status)) {
      outcome.value = { kind: "forbidden" };
    } else if (status === 404) {
      outcome.value = { kind: "empty" };
    } else if (status === 400) {
      outcome.value = {
        kind: "input",
        text: (e as RoutePlanError).message || t("route.generate.badInput"),
      };
    } else {
      outcome.value = { kind: "error" };
    }
  } finally {
    busy.value = false;
  }
}

/**
 * 把这条航路交给飞行计划页。
 *
 * **只交机场和航路串，不交巡航高度。** 上面那个高度框是喂给规划器的**输入**
 * （「按这个高度选航路」），而计划里那一栏要的是 `FL350` 这种写法 —— 35000 和
 * FL350 是两种写法，而过渡高度以下根本不该写成 FL。猜错会填出一个**格式合法但
 * 意思不对**的高度，那种错误 422 拦不住，因为它没错。
 *
 * 交接是一次性的，见 lib/planDraft.ts。
 */
function toFlightPlan() {
  if (!plan.value) return;
  const ok = saveDraft({
    departure: plan.value.from,
    arrival: plan.value.to,
    // **交改写后的那串**，不是规划器原本那串 —— 换了跑道和程序却填进去一条旧的，
    // 是这个功能最容易犯的错，而它一路到管制员那边才看得出来。
    route: route.value || plan.value.route,
    source: plan.value.source,
  });
  // 存不下就别跳 —— 跳过去什么都没填才是真的莫名其妙。
  if (ok) window.location.href = "/flightplan";
}
</script>

<template>
  <section class="flex flex-col gap-4">
    <form class="flex flex-col gap-4" @submit.prevent="generate">
      <div class="grid gap-4 @md:grid-cols-3">
        <label class="block">
          <span class="mb-1 block text-sm font-medium text-ink">{{
            t("route.generate.from")
          }}</span>
          <input
            v-model="from"
            class="input font-mono uppercase placeholder:font-sans placeholder:normal-case"
            maxlength="4"
            autocomplete="off"
            :placeholder="t('route.example', { value: 'ZBAA' })"
          />
        </label>
        <label class="block">
          <span class="mb-1 block text-sm font-medium text-ink">{{
            t("route.generate.to")
          }}</span>
          <input
            v-model="to"
            class="input font-mono uppercase placeholder:font-sans placeholder:normal-case"
            maxlength="4"
            autocomplete="off"
            :placeholder="t('route.example', { value: 'ZSSS' })"
          />
        </label>
        <label class="block">
          <span class="mb-1 block text-sm font-medium text-ink">{{
            t("route.generate.level")
          }}</span>
          <input
            v-model="level"
            class="input font-mono uppercase placeholder:font-sans placeholder:normal-case"
            autocomplete="off"
            autocapitalize="characters"
            spellcheck="false"
            :aria-invalid="levelFt === 'invalid'"
            :aria-describedby="levelHintId"
            :placeholder="t('route.example', { value: 'FL350' })"
          />
          <span
            :id="levelHintId"
            class="mt-1 block text-xs"
            :class="levelFt === 'invalid' ? 'text-danger' : 'text-muted'"
          >
            {{
              levelFt === "invalid"
                ? t("route.generate.levelInvalid")
                : levelFt
                  ? t("route.generate.levelFt", { ft: String(levelFt) })
                  : t("route.generate.levelHint")
            }}
          </span>
        </label>
      </div>

      <button
        type="submit"
        class="btn btn-primary self-start"
        :disabled="busy || !from.trim() || !to.trim() || levelFt === 'invalid'"
      >
        {{ busy ? t("route.generate.working") : t("route.generate.action") }}
      </button>
    </form>

    <!-- 输入有误（400）留在一行字里：那是「改输入」，不是一种页面状态。 -->
    <p v-if="outcome?.kind === 'input'" class="text-sm text-danger">
      {{ outcome.text }}
    </p>
    <!-- 没权限：说清楚是权限，不是故障。规划器要读资料库，这一页的前端不替它判权限。 -->
    <StateCard
      v-else-if="outcome?.kind === 'forbidden'"
      kind="forbidden"
      :title="t('route.generate.forbidden.title')"
      :body="t('route.generate.forbidden.body')"
    />
    <!-- 404：这对机场在这个高度上没有走法。读到了、确实没有 —— 是「空」，不是失败。 -->
    <StateCard
      v-else-if="outcome?.kind === 'empty'"
      kind="empty"
      :title="t('route.generate.noRoute')"
      compact
    />
    <StateCard
      v-else-if="outcome?.kind === 'error'"
      kind="error"
      :title="t('route.generate.failed')"
      :retry-label="t('common.retry')"
      compact
      @retry="generate"
    />

    <template v-if="plan">
      <!-- 汇编发布 vs 算出来的：见组件顶上第 1 条。 -->
      <p class="text-xs text-muted">
        {{
          plan.source === "published"
            ? t("route.generate.published")
            : t("route.generate.computed")
        }}
        <span v-if="plan.publishedName" class="font-mono">
          · {{ plan.publishedName }}</span
        >
        <!--
          用没用受限汇编。**对每个级别都显示**，包括看不到开关的人 —— 否则「没有开关」
          和「功能坏了」在界面上长得一模一样，而这一行正是答案。
          值取 can-db 报的 `plan.unrestricted`，不是设置里那个开关：答案该由产出它的那一
          方描述，而不是由发起请求的一方记着自己传了什么。
        -->
        <span v-if="plan.unrestricted">
          · {{ t("route.generate.withoutRestricted") }}</span
        >
        <span v-if="plan.alternatives">
          · {{ t("route.generate.alternatives") }} {{ plan.alternatives }}</span
        >
      </p>

      <!-- 可以直接填的那串。等宽、可选中 —— 它是拿来复制的。 -->
      <p class="card break-all p-3 font-mono text-sm text-ink">
        {{ route || plan.route }}
      </p>

      <button
        type="button"
        class="btn btn-secondary self-start"
        @click="toFlightPlan"
      >
        {{ t("route.generate.toFlightPlan") }}
      </button>

      <!-- 跑道与进离场程序。规划器挑的那两条是它的默认值，见组件顶上。 -->
      <ProcedurePicker
        :messages="messages"
        :departure="plan.from"
        :arrival="plan.to"
        :enroute="enroute"
        :route="route || plan.route"
        :departure-point="departurePoint"
        :arrival-point="arrivalPoint"
        @update:route="route = $event"
      />

      <div class="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted">
        <span>
          {{ t("route.generate.distance") }}
          <span class="font-mono text-ink">{{
            plan.distanceKm.toFixed(0)
          }}</span>
          km
        </span>
        <span>
          {{ t("route.generate.direct") }}
          <span class="font-mono">{{ plan.directKm.toFixed(0) }}</span> km
        </span>
        <span v-if="plan.minSafeAltM">
          {{ t("route.generate.minSafe") }}
          <span class="font-mono">{{ plan.minSafeAltM }}</span> m
        </span>
      </div>

      <!-- 安全提示，见组件顶上第 2 条。刻意用告警样式而不是一行灰字。 -->
      <p v-if="plan.levelBelowMtca" class="card border-danger p-3 text-sm">
        {{ t("route.generate.belowMtca") }}
        <span v-if="plan.mtcaM" class="font-mono">{{ plan.mtcaM }} m</span>
      </p>

      <!-- 规划器的降级记录，见组件顶上第 3 条。 -->
      <ul
        v-if="plan.notes?.length"
        class="flex list-disc flex-col gap-1 pl-5 text-sm text-muted"
      >
        <li v-for="(note, i) in plan.notes" :key="i">{{ note }}</li>
      </ul>

      <!--
        限制。**不能只摆原文。**

        `aipAccess` 不到受限档时 can-db 抹掉 `code` 和 `body`（汇编原文是内容），但
        限制本身照报 —— 规则对每个级别生效。只渲染原文的话，公众级看到的是一排标着
        「限制」的空卡片，比不显示更糟。

        所以：有原文就摆原文；没有就摆**哪几段受限**，那是这时候剩下的全部信息，也正
        是要传达的东西。
      -->
      <div v-if="plan.restrictions.length" class="flex flex-col gap-2">
        <p class="text-xs font-medium text-ink">
          {{ t("route.generate.restrictions") }}
        </p>
        <div
          v-for="(r, i) in plan.restrictions"
          :key="i"
          class="card p-3 text-sm text-muted"
        >
          <template v-if="r.body">
            <span v-if="r.code" class="font-mono text-ink">{{ r.code }} </span>
            {{ r.body }}
          </template>
          <template v-else>
            <p class="text-ink">{{ t("route.generate.restrictedLegs") }}</p>
            <p class="mt-1 font-mono text-xs">
              <span v-for="(l, j) in r.legs ?? []" :key="j" class="mr-3">
                {{ l.airway }} {{ l.from }}–{{ l.to }}
              </span>
            </p>
            <p class="mt-1 text-xs text-faint">
              {{ t("route.generate.restrictionTextWithheld") }}
            </p>
          </template>
        </div>
      </div>

      <div v-if="plan.airspaces.length" class="flex flex-col gap-2">
        <p class="text-xs font-medium text-ink">
          {{ t("route.generate.airspaces") }}
        </p>
        <p
          v-for="(a, i) in plan.airspaces"
          :key="i"
          class="card p-3 text-sm text-muted"
        >
          <span class="font-mono text-ink">{{ a.code ?? a.name }} </span>
          <span v-if="a.localType">· {{ a.localType }} </span>
          <span v-if="a.activeTime">· {{ a.activeTime }}</span>
        </p>
      </div>
    </template>
  </section>
</template>
