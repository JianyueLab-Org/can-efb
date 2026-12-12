<script setup lang="ts">
/**
 * 设置。三块，来路完全不同，所以分开放：
 *
 * 1. **账户** —— 只读，来自会话。改资料在主站，这里不重复一套表单：那会变成
 *    第二个可以改成员数据的地方，而它们迟早会对不上。
 * 2. **SimBrief 绑定** —— 真的写 can-api（`/api/v1/pilot/simbrief`）。绑的时候
 *    那边会先向 SimBrief 验证再存，而且**存的是数字 ID 而不是你输入的别名**，
 *    所以绑定成功后回显的值可能和输入的不一样，这是对的。
 * 3. **本机偏好** —— 主题、语言、「显示受限汇编」，全部只存在这台设备上。它们不值得占用
 *    can-api 的一张表，而且换一台设备本来就该重新选。
 * 4. **键盘快捷键** —— 只是一张说明，按键由各自的组件实现（命令面板在 can-ui，钉板在
 *    `MapPinboard`，查看器在 `ChartViewer`）。改了那边的按键，这张表跟着改。
 *
 * 跨站链接和退出登录在外壳里（can-ui 的 CanFrame）的顶栏上。这一页不重复。
 */
import { onMounted, ref, useId, watch } from "vue";
import { api, describeFailure } from "@/lib/canApi";
import { AIP_RESTRICTED_CALL } from "@/lib/charts";
import { createTranslator } from "@/lib/i18n";
import { hideNaip, setHideNaip } from "@/lib/naip";
import {
  Icon,
  LANGUAGES,
  ThemeLangControls,
  useThemeMode,
} from "@jianyuelab-org/can-ui";
import PanelSection from "@/components/ui/PanelSection.vue";
import StateCard from "@/components/ui/StateCard.vue";

const props = defineProps<{
  messages: Record<string, unknown>;
  /** 外壳文案（`efb.frame`），给主题语言那一行。 */
  chrome: Record<string, unknown>;
  userName: string;
  userId: string;
  email: string;
  rating: number;
  /** 只决定「显示受限汇编」那一行出不出，不是权限判断（can-db 那边是 cap）。 */
  aipAccess: number;
  locale: string;
}>();
const t = createTranslator(props.messages);

/* -------------------------------------------------------------- SimBrief */
const simbriefId = ref<string | null>(null);
const identifier = ref("");
const busy = ref(false);
const loading = ref(true);
/** 读绑定状态失败。和「未绑定」分开，否则失败会被画成没绑定。 */
const loadFailed = ref(false);
/** 读绑定失败时那一句具体原因，给状态卡的正文。 */
const loadFailure = ref("");
const notice = ref<{ kind: "ok" | "error"; text: string } | null>(null);
const simbriefInputId = useId();

async function loadSimbrief() {
  loading.value = true;
  loadFailed.value = false;
  loadFailure.value = "";
  notice.value = null;
  const result = await api<{ simbriefId: string | null }>(
    "/api/v1/pilot/simbrief",
  );
  loading.value = false;
  if (result.ok) {
    simbriefId.value = result.data.simbriefId ?? null;
    return;
  }
  // **读失败不等于没绑定。** 只设横幅的话 simbriefId 留在 null，模板落进「未绑定」
  // 那一支并摆出输入框 —— 一句假话，可能让人以为绑定掉了、再绑一次。所以失败单独
  // 一个状态，用状态卡说清楚，模板里有它自己的分支。
  loadFailed.value = true;
  loadFailure.value = describeFailure(t, result);
}

async function link() {
  if (busy.value || !identifier.value.trim()) return;
  busy.value = true;
  notice.value = null;

  const result = await api<{ simbriefId: string }>("/api/v1/pilot/simbrief", {
    method: "POST",
    body: JSON.stringify({ identifier: identifier.value.trim() }),
  });
  busy.value = false;

  if (!result.ok) {
    notice.value = { kind: "error", text: describeFailure(t, result) };
    return;
  }
  simbriefId.value = result.data.simbriefId;
  identifier.value = "";
  notice.value = { kind: "ok", text: t("settings.simbrief.linked") };
}

async function unlink() {
  if (busy.value) return;
  busy.value = true;
  notice.value = null;
  const result = await api("/api/v1/pilot/simbrief", { method: "DELETE" });
  busy.value = false;

  if (!result.ok) {
    notice.value = { kind: "error", text: describeFailure(t, result) };
    return;
  }
  simbriefId.value = null;
  notice.value = { kind: "ok", text: t("settings.simbrief.unlinked") };
}

/* ------------------------------------------------------------ 本机偏好 */
/*
 * 「显示受限汇编（NAIP）」。3 级（受限可调用）以下不显示：对他们 can-db 那边恒为空
 * 转，摆出来只会让人以为自己错过了什么。
 *
 * 开关说的是正面那件事（打开 = 显示），存的仍是 `lib/naip.ts` 的「隐藏」：
 * `efb.hideNaip`，没存过或不是 "0" 就隐藏，默认仍是隐藏。所以开关的状态是它的反面。
 * 以前标签写「不使用受限汇编」，打开是不用、关掉是用 —— 一个双重否定。
 *
 * 本地镜像一份、挂载后才读：服务端不知道 localStorage，直接绑 `hideNaip` 会让水合
 * 前后对不上。初值取默认（隐藏），和服务端渲染的一致。之后跟着它走，别的标签页改了这
 * 里也变。
 */
const canHideNaip = props.aipAccess >= AIP_RESTRICTED_CALL;
const naipShown = ref(false);
const naipLabelId = useId();
watch(hideNaip, (hidden) => {
  naipShown.value = !hidden;
});

/* ---------------------------------------------------------- 主题与语言的字 */
/*
 * can-ui 的 ThemeLangControls 只有图标（顶栏上省地方）。设置页里把当前选的写出来，
 * 人才知道那两个按钮是什么、现在是什么。
 */
const themeMode = useThemeMode();
const themeMounted = ref(false);
const chromeT = createTranslator(props.chrome);
const languageName =
  LANGUAGES.find((l) => l.code === props.locale)?.name ?? props.locale;

/* ------------------------------------------------------------- 键盘快捷键 */
/** `keys` 是几种同义的按法，每种是一串一起按的键帽。 */
const shortcutGroups: {
  title: string;
  rows: { keys: string[][]; label: string }[];
}[] = [
  {
    title: t("settings.shortcuts.global"),
    rows: [
      {
        keys: [
          ["⌘", "K"],
          ["Ctrl", "K"],
        ],
        label: t("settings.shortcuts.palette"),
      },
    ],
  },
  {
    title: t("settings.shortcuts.pinboard"),
    rows: [
      { keys: [["←"], ["→"]], label: t("settings.shortcuts.pinMove") },
      { keys: [["Home"], ["End"]], label: t("settings.shortcuts.pinEnds") },
      { keys: [["Enter"]], label: t("settings.shortcuts.pinOpen") },
    ],
  },
  {
    title: t("settings.shortcuts.viewer"),
    rows: [
      { keys: [["+"], ["-"]], label: t("settings.shortcuts.zoom") },
      { keys: [["0"]], label: t("settings.shortcuts.fit") },
      { keys: [["["], ["]"]], label: t("settings.shortcuts.prevNext") },
      { keys: [["N"]], label: t("settings.shortcuts.night") },
      { keys: [["Esc"]], label: t("settings.shortcuts.close") },
    ],
  },
];

onMounted(() => {
  naipShown.value = !hideNaip.value;
  themeMounted.value = true;
  void loadSimbrief();
});
</script>

<template>
  <div class="space-y-8">
    <PanelSection
      :title="t('settings.account.title')"
      :description="t('settings.account.hint')"
    >
      <dl class="grid gap-4 @xs:grid-cols-2 @2xl:grid-cols-4">
        <div>
          <dt class="text-xs uppercase tracking-wide text-faint">
            {{ t("settings.account.name") }}
          </dt>
          <dd class="mt-0.5 truncate text-sm font-medium text-ink">
            {{ userName }}
          </dd>
        </div>
        <div>
          <dt class="text-xs uppercase tracking-wide text-faint">
            {{ t("settings.account.id") }}
          </dt>
          <dd class="mt-0.5 font-mono text-sm text-ink">{{ userId }}</dd>
        </div>
        <div>
          <dt class="text-xs uppercase tracking-wide text-faint">
            {{ t("settings.account.email") }}
          </dt>
          <dd class="mt-0.5 truncate text-sm text-ink">{{ email }}</dd>
        </div>
        <div>
          <dt class="text-xs uppercase tracking-wide text-faint">
            {{ t("settings.account.rating") }}
          </dt>
          <dd class="mt-0.5 text-sm text-ink">{{ rating }}</dd>
        </div>
      </dl>
    </PanelSection>

    <PanelSection
      :title="t('settings.local.title')"
      :description="t('settings.local.hint')"
    >
      <div class="space-y-4">
        <div v-if="canHideNaip" class="flex items-center justify-between gap-4">
          <div class="min-w-0">
            <p :id="naipLabelId" class="text-sm font-medium text-ink">
              {{ t("settings.local.showNaip") }}
            </p>
            <p class="text-xs text-muted">
              {{ t("settings.local.showNaipHint") }}
            </p>
          </div>
          <!-- 打开 = 显示 NAIP；存的是「隐藏」，所以写进去的是反面。见 naipShown 上面。 -->
          <button
            type="button"
            role="switch"
            :aria-checked="naipShown"
            :aria-labelledby="naipLabelId"
            :class="[
              'relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors',
              naipShown ? 'bg-can' : 'bg-[var(--color-faint)]',
            ]"
            @click="setHideNaip(naipShown)"
          >
            <span
              :class="[
                'my-0.5 size-5 rounded-full bg-white shadow-card transition-transform',
                naipShown ? 'translate-x-5' : 'translate-x-0.5',
              ]"
            ></span>
          </button>
        </div>

        <div class="flex items-center justify-between gap-4">
          <div class="min-w-0">
            <p class="text-sm font-medium text-ink">
              {{ t("settings.local.theme") }}
            </p>
            <p class="text-xs text-muted">
              {{ t("settings.local.themeHint") }}
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-3">
            <p class="text-right text-xs leading-5 text-muted">
              <span class="block">{{
                t("settings.local.themeCurrent", {
                  mode: themeMounted ? chromeT(`theme.${themeMode}`) : "…",
                })
              }}</span>
              <span class="block">{{
                t("settings.local.languageCurrent", { language: languageName })
              }}</span>
            </p>
            <ThemeLangControls :locale="locale" :messages="chrome" />
          </div>
        </div>
      </div>
    </PanelSection>

    <PanelSection
      :title="t('settings.simbrief.title')"
      :description="t('settings.simbrief.hint')"
    >
      <div
        v-if="notice"
        :class="[
          'mb-4 flex items-start gap-2 rounded-control px-3 py-2 text-sm',
          notice.kind === 'ok'
            ? 'bg-success-bg text-success-fg'
            : 'bg-danger-bg text-danger-fg',
        ]"
        role="status"
      >
        <Icon
          :name="notice.kind === 'ok' ? 'checkCircle' : 'exclamationTriangle'"
          class="mt-px size-4 shrink-0"
        />
        <span>{{ notice.text }}</span>
      </div>

      <StateCard
        v-if="loading"
        kind="loading"
        :title="t('common.loading')"
        compact
      />
      <!-- **读失败不等于没绑定**：这一支必须排在「未绑定」前面，见 loadSimbrief()。 -->
      <StateCard
        v-else-if="loadFailed"
        kind="error"
        :title="t('settings.simbrief.loadFailed')"
        :body="loadFailure || undefined"
        :retry-label="t('common.retry')"
        compact
        @retry="loadSimbrief"
      />

      <div
        v-else-if="simbriefId"
        class="flex flex-wrap items-center gap-3 text-sm"
      >
        <span class="badge badge-success">
          <Icon name="checkCircle" class="size-3" />
          {{ t("settings.simbrief.bound") }}
        </span>
        <span class="font-mono text-ink">{{ simbriefId }}</span>
        <button
          type="button"
          class="btn btn-danger ml-auto"
          :disabled="busy"
          @click="unlink"
        >
          {{ t("settings.simbrief.unlink") }}
        </button>
      </div>

      <form
        v-else
        class="flex flex-col gap-2 @sm:flex-row"
        @submit.prevent="link"
      >
        <label :for="simbriefInputId" class="sr-only">{{
          t("settings.simbrief.placeholder")
        }}</label>
        <input
          :id="simbriefInputId"
          v-model="identifier"
          class="input @sm:max-w-xs"
          autocomplete="off"
          :placeholder="t('settings.simbrief.placeholder')"
        />
        <button
          type="submit"
          class="btn btn-primary"
          :disabled="busy || !identifier.trim()"
        >
          {{ t("settings.simbrief.link") }}
        </button>
      </form>
    </PanelSection>

    <PanelSection
      :title="t('settings.shortcuts.title')"
      :description="t('settings.shortcuts.hint')"
    >
      <div class="grid gap-6 @2xl:grid-cols-3">
        <section v-for="group in shortcutGroups" :key="group.title">
          <h3 class="mb-2 text-xs font-medium text-muted">
            {{ group.title }}
          </h3>
          <dl class="divide-y divide-subtle">
            <div
              v-for="row in group.rows"
              :key="row.label"
              class="flex items-center justify-between gap-4 py-1.5"
            >
              <dt class="text-sm text-ink">{{ row.label }}</dt>
              <dd class="flex shrink-0 items-center gap-1.5">
                <template v-for="(combo, i) in row.keys" :key="i">
                  <span v-if="i > 0" class="text-xs text-faint">/</span>
                  <span class="flex items-center gap-0.5">
                    <kbd v-for="key in combo" :key="key" class="keycap">{{
                      key
                    }}</kbd>
                  </span>
                </template>
              </dd>
            </div>
          </dl>
        </section>
      </div>
    </PanelSection>
  </div>
</template>

<style scoped>
.keycap {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.5rem;
  height: 1.5rem;
  padding: 0 0.375rem;
  border: 1px solid var(--border-subtle);
  border-bottom-width: 2px;
  border-radius: 0.375rem;
  background: var(--surface-sunken);
  color: var(--color-ink);
  font-family: inherit;
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1;
}
</style>
