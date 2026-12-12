<script setup lang="ts">
/** 航图弹出层的一行：类别、名称、页码、「自动」标记，右边是钉住按钮。 */
import ChartPinButton from "@/components/ChartPinButton.vue";
import { CHART_TAG_CLASS } from "@/components/chartTags";
import type { ChartEntry } from "@/lib/charts";

defineProps<{
  chart: ChartEntry;
  pinned: boolean;
  /** 计划和程序选择自动挑中的。 */
  auto: boolean;
  labels: { auto: string; autoHint: string };
  /** 钉住按钮的名字，带机场和角色：「钉住 ZSPD 机场图（落地）」。 */
  pinLabel: string;
}>();
const emit = defineEmits<{ open: []; toggle: [] }>();
</script>

<template>
  <li class="flex items-stretch gap-1" :data-chart="chart.id">
    <button type="button" class="map-chart-pin-row" @click="emit('open')">
      <span
        class="w-10 shrink-0 font-mono text-xs font-semibold"
        :class="CHART_TAG_CLASS[chart.category]"
      >
        {{ chart.category }}
      </span>
      <span class="min-w-0 flex-1">
        <span class="block truncate text-sm text-ink">{{ chart.name }}</span>
        <span
          v-if="chart.page || auto"
          class="mt-0.5 flex items-center gap-2 text-xs text-muted"
        >
          <span v-if="chart.page" class="font-mono">{{ chart.page }}</span>
          <span v-if="auto" class="badge" :title="labels.autoHint">
            <span class="map-pin-auto-dot" aria-hidden="true" />
            {{ labels.auto }}
          </span>
        </span>
      </span>
    </button>
    <ChartPinButton
      :pinned="pinned"
      :label="pinLabel"
      @toggle="emit('toggle')"
    />
  </li>
</template>
