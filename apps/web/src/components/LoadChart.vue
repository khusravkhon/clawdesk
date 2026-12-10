<script setup lang="ts">
// One measure in percent over the last ten minutes: a line, a recessive grid, and the exact reading on hover.
import { computed, ref } from "vue";

const props = defineProps<{ points: { at: number; value: number }[]; label: string; timeLabels: [string, string] }>();

const W = 320, H = 96, LEFT = 30, RIGHT = 6, TOP = 6, BOTTOM = 4;
const WINDOW_MS = 10 * 60_000;
const end = computed(() => props.points.at(-1)?.at ?? 0);
const x = (at: number) => LEFT + (1 - (end.value - at) / WINDOW_MS) * (W - LEFT - RIGHT);
const y = (value: number) => TOP + (1 - value / 100) * (H - TOP - BOTTOM);
const shown = computed(() => props.points.filter((p) => end.value - p.at <= WINDOW_MS));
const line = computed(() => shown.value.map((p) => `${x(p.at).toFixed(1)},${y(p.value).toFixed(1)}`).join(" "));

const hover = ref<{ at: number; value: number } | null>(null);
function onMove(event: PointerEvent): void {
  const box = (event.currentTarget as SVGElement).getBoundingClientRect();
  const at = end.value - (1 - ((event.clientX - box.left) / box.width * W - LEFT) / (W - LEFT - RIGHT)) * WINDOW_MS;
  let best: { at: number; value: number } | null = null;
  for (const p of shown.value) if (!best || Math.abs(p.at - at) < Math.abs(best.at - at)) best = p;
  hover.value = best;
}
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
</script>

<template>
  <figure class="load-chart">
    <svg :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="label" @pointermove="onMove" @pointerleave="hover = null">
      <g v-for="tick in [0, 50, 100]" :key="tick">
        <line :x1="LEFT" :x2="W - RIGHT" :y1="y(tick)" :y2="y(tick)" class="grid" />
        <text :x="LEFT - 6" :y="y(tick) + 3.5" class="tick">{{ tick }}%</text>
      </g>
      <polyline v-if="shown.length > 1" :points="line" class="line" />
      <template v-if="hover">
        <line :x1="x(hover.at)" :x2="x(hover.at)" :y1="TOP" :y2="H - BOTTOM" class="cross" />
        <circle :cx="x(hover.at)" :cy="y(hover.value)" r="4" class="dot" />
      </template>
    </svg>
    <figcaption>
      <span>{{ timeLabels[0] }}</span>
      <span v-if="hover" class="reading">{{ clock(hover.at) }} — {{ hover.value }}%</span>
      <span>{{ timeLabels[1] }}</span>
    </figcaption>
  </figure>
</template>

<style scoped>
.load-chart { margin: 10px 0 0; --chart-line: #15803d; }
:root[data-theme="dark"] .load-chart { --chart-line: #1fb455; }
svg { display: block; width: 100%; height: auto; touch-action: none; }
.grid { stroke: var(--border); stroke-width: 1; }
.tick { fill: var(--muted); font-size: 9px; text-anchor: end; }
.line { fill: none; stroke: var(--chart-line); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.cross { stroke: var(--border-hover); stroke-width: 1; }
.dot { fill: var(--chart-line); stroke: var(--surface-solid); stroke-width: 2; }
figcaption { display: flex; justify-content: space-between; gap: 8px; padding-left: 9%; font-size: 12px; color: var(--muted); }
.reading { color: var(--text); font-variant-numeric: tabular-nums; }
</style>
