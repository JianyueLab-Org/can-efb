<script setup lang="ts">
/**
 * 「草稿与已提交的计划不同」那一条，以及「放弃草稿」。
 *
 * SimBrief 导入、航路生成、手改都只改表单。没有这一条，表单里是 CES5303 ZSPD→ZGGG
 * 而网上挂着的是 CES5104 ZBAA→ZSPD，界面上只有一句「已导入」—— 按下提交才发现换掉
 * 的是另一班。这一条就是提交前的确认，所以提交按钮本身不再弹确认。
 *
 * 「放弃草稿」是导入的撤销：表单回到已提交的那份。
 */
import { createTranslator } from "@/lib/i18n";
import type { PlanChange } from "@/lib/flightPlan";
import { Icon } from "@jianyuelab-org/can-ui";

const props = defineProps<{
  messages: Record<string, unknown>;
  changes: readonly PlanChange[];
  disabled: boolean;
}>();
const emit = defineEmits<{ discard: [] }>();
const t = createTranslator(props.messages);

function show(change: PlanChange, value: string): string {
  if (!value) return t("flightplan.diff.blank");
  return change.field === "flightRules"
    ? t(`flightplan.rules.${value}`)
    : value;
}
</script>

<template>
  <div
    class="rounded-card border border-subtle bg-warning-bg px-4 py-3 text-sm text-warning-fg"
  >
    <div class="flex flex-wrap items-start gap-x-3 gap-y-2">
      <Icon name="exclamationTriangle" class="mt-px size-4 shrink-0" />
      <div class="min-w-0 flex-1">
        <p class="font-semibold">{{ t("flightplan.diff.title") }}</p>
        <p class="mt-0.5 text-xs">{{ t("flightplan.diff.hint") }}</p>
      </div>
      <button
        type="button"
        class="btn btn-secondary shrink-0"
        :disabled="disabled"
        @click="emit('discard')"
      >
        <Icon name="arrowPath" class="size-4" />
        {{ t("flightplan.actions.discardDraft") }}
      </button>
    </div>
    <dl
      class="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs"
    >
      <template v-for="change in changes" :key="change.field">
        <dt class="font-medium">
          {{ t(`flightplan.fields.${change.field}`) }}
        </dt>
        <dd class="min-w-0 font-mono break-words">
          <s>{{ show(change, change.filed) }}</s>
          {{ " → " }}
          <strong class="font-semibold">{{
            show(change, change.draft)
          }}</strong>
        </dd>
      </template>
    </dl>
  </div>
</template>
