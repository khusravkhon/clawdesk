<script setup lang="ts">
import type { GatewayConnectionState, ServerLoadDto } from "@clawdesk/shared";
import { NAlert, NButton, NCard, NDescriptions, NDescriptionsItem, NEmpty, NList, NListItem, NPopconfirm, NProgress, NSpace, NTag, NThing } from "naive-ui";
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import PageHeader from "../components/ui/PageHeader.vue";
import { useSystemStore } from "../stores/system";
import { api, ApiError } from "../api/client";
import { formatBytes } from "../format";
import LoadChart from "../components/LoadChart.vue";

const { t, locale } = useI18n();
const system = useSystemStore();
const restarting = ref(false);
const restartResult = ref<"success" | "error" | "warning" | null>(null);
const restartText = ref("");

async function restartGateway(): Promise<void> {
  if (restarting.value) return;
  restarting.value = true;
  restartResult.value = null;
  try {
    await api.system.restartGateway();
    restartResult.value = "success";
    restartText.value = t("status.restart.success");
  } catch (error) {
    const code = error instanceof ApiError ? error.body.error : "gateway_restart_unconfirmed";
    const keys: Record<string, string> = {
      gateway_restart_busy: "busy", gateway_unavailable: "unavailable",
      gateway_restart_rejected: "rejected", gateway_restart_unconfirmed: "unconfirmed",
    };
    restartResult.value = code === "gateway_restart_rejected" || code === "gateway_unavailable" ? "error" : "warning";
    restartText.value = t(`status.restart.${keys[code] ?? "unconfirmed"}`);
  } finally {
    restarting.value = false;
    await system.refresh();
  }
}

const stateType: Record<GatewayConnectionState, "success" | "warning" | "error" | "info" | "default"> = {
  idle: "default",
  connecting: "info",
  connected: "success",
  pairing_required: "warning",
  auth_failed: "error",
  disconnected: "error",
};

// --- Server load: the server samples itself every five seconds and keeps ten minutes; the page just follows.
const load = ref<ServerLoadDto | null>(null);
const bytes = (value: number) => formatBytes(value, locale.value);
const percent = (used: number, total: number) => (total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0);
const barStatus = (value: number): "success" | "warning" | "error" => (value >= 90 ? "error" : value >= 75 ? "warning" : "success");
const bars = computed(() => {
  const now = load.value;
  if (!now) return [];
  const usage = (key: string, part: { usedBytes: number; totalBytes: number }) => ({ key, value: percent(part.usedBytes, part.totalBytes), detail: t("status.load.of", { used: bytes(part.usedBytes), total: bytes(part.totalBytes) }) });
  return [
    { key: "cpu", value: now.cpuPercent, detail: t("status.load.cores", { n: now.cores }) },
    usage("memory", now.memory),
    ...(now.swap?.totalBytes ? [usage("swap", now.swap)] : []),
    ...(now.disk ? [usage("disk", now.disk)] : []),
  ];
});
const charts = computed(() => (["cpu", "memory"] as const).map((key) => ({
  key,
  points: (load.value?.history ?? []).map((h) => ({ at: h.at, value: key === "cpu" ? h.cpuPercent : h.memoryPercent })),
})));
const refreshLoad = () => api.system.load().then((value) => { load.value = value; }, () => {});

let timer: ReturnType<typeof setInterval> | undefined;
let loadTimer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  void system.refresh();
  void refreshLoad();
  timer = setInterval(() => void system.refresh(), 5_000);
  loadTimer = setInterval(() => void refreshLoad(), 5_000);
});
onUnmounted(() => { clearInterval(timer); clearInterval(loadTimer); });
</script>

<template>
  <div>
    <page-header :title="t('status.title')">
      <n-button :loading="system.loading" @click="system.refresh()">{{ t("status.refresh") }}</n-button>
    </page-header>
    <n-space vertical size="large">
      <n-alert v-if="!system.panelReachable" type="error">{{ t("status.unreachable") }}</n-alert>

      <n-card v-if="load" :title="t('status.load.title')" data-testid="server-load">
        <div class="load-bars">
          <div v-for="bar in bars" :key="bar.key" class="load-bar">
            <div class="load-head"><strong>{{ t('status.load.' + bar.key) }}</strong><span class="muted">{{ bar.detail }}</span></div>
            <n-progress type="line" :percentage="bar.value" :status="barStatus(bar.value)" :height="10" :aria-label="t('status.load.' + bar.key)" />
          </div>
        </div>
        <div v-if="(load.history.length ?? 0) > 1" class="load-bars load-charts">
          <div v-for="chart in charts" :key="chart.key">
            <strong class="chart-title">{{ t('status.load.chart.' + chart.key) }}</strong>
            <load-chart :points="chart.points" :label="t('status.load.chart.' + chart.key)" :time-labels="[t('status.load.chart.from'), t('status.load.chart.now')]" />
          </div>
        </div>
        <n-alert v-if="bars.some((bar) => bar.key !== 'cpu' && bar.value >= 90)" type="warning" class="mt">{{ t("status.load.tight") }}</n-alert>
        <table v-if="load.containers" class="load-table">
          <thead><tr><th>{{ t("status.load.container") }}</th><th>{{ t("status.load.memory") }}</th><th>{{ t("status.load.cpu") }}</th></tr></thead>
          <tbody>
            <tr v-for="c in load.containers" :key="c.name"><td>{{ c.name }}</td><td>{{ bytes(c.memoryBytes) }}</td><td>{{ c.cpuPercent }}%</td></tr>
            <tr v-if="load.sandboxes?.count"><td>{{ t("status.load.sandboxes", { n: load.sandboxes.count }) }}</td><td>{{ bytes(load.sandboxes.memoryBytes) }}</td><td>{{ load.sandboxes.cpuPercent }}%</td></tr>
          </tbody>
        </table>
        <p class="muted load-note">{{ t("status.load.about") }}</p>
      </n-card>

      <template v-if="system.health">
        <n-card :title="t('status.gateway')">
          <div id="gateway-restart" class="restart-controls">
            <p>{{ t("status.restart.about") }}</p>
            <n-popconfirm :positive-text="t('status.restart.button')" :negative-text="t('status.restart.cancel')" @positive-click="() => { void restartGateway(); }">
              <template #trigger>
                <n-button :loading="restarting" :disabled="restarting || system.health.gateway.state !== 'connected'" secondary>{{ t("status.restart.button") }}</n-button>
              </template>
              {{ t("status.restart.confirm") }}
            </n-popconfirm>
            <n-alert v-if="restarting" type="info" class="mt">{{ t("status.restart.waiting") }}</n-alert>
            <n-alert v-else-if="restartResult" :type="restartResult" class="mt">{{ restartText }}</n-alert>
            <n-alert v-else-if="system.health.gateway.state !== 'connected'" type="warning" class="mt">{{ t("status.restart.unavailable") }}</n-alert>
          </div>
          <n-descriptions :column="1" label-placement="left" bordered>
            <n-descriptions-item :label="t('status.panel')">{{ system.health.version }}</n-descriptions-item>
            <n-descriptions-item label="Gateway">
              <n-tag :type="stateType[system.health.gateway.state]" size="small">
                {{ t(`status.state.${system.health.gateway.state}`) }}
              </n-tag>
            </n-descriptions-item>
            <n-descriptions-item :label="t('status.version')">{{ system.health.gateway.serverVersion ?? "—" }}</n-descriptions-item>
            <n-descriptions-item :label="t('status.protocol')">{{ system.health.gateway.protocol ?? "—" }}</n-descriptions-item>
            <n-descriptions-item :label="t('status.scopes')">
              <n-space size="small">
                <n-tag v-for="scope in system.health.gateway.scopes" :key="scope" size="small">{{ scope }}</n-tag>
              </n-space>
            </n-descriptions-item>
          </n-descriptions>
          <n-alert v-if="system.health.gateway.hint" type="warning" class="mt">{{ system.health.gateway.hint }}</n-alert>
        </n-card>

        <n-card :title="t('status.agents')">
          <n-alert v-if="system.agentsError" type="error">{{ system.agentsError }}</n-alert>
          <n-empty v-else-if="!system.agents?.agents.length" :description="t('status.noAgents')">
            <template #extra><n-button size="small" round @click="$router.push('/agents/new')">{{ t("agents.create") }}</n-button></template>
          </n-empty>
          <n-list v-else>
            <n-list-item v-for="agent in system.agents.agents" :key="agent.id">
              <n-thing :title="`${agent.emoji ?? '🤖'} ${agent.name}`" :description="agent.model ?? undefined">
                <template #header-extra>
                  <n-space size="small">
                    <n-tag v-if="agent.isDefault" type="success" size="small">{{ t("status.default") }}</n-tag>
                    <n-tag v-if="!agent.role" size="small">{{ t("status.notInPanel") }}</n-tag>
                  </n-space>
                </template>
                <code>{{ agent.id }}</code>
              </n-thing>
            </n-list-item>
          </n-list>
        </n-card>
      </template>
    </n-space>
  </div>
</template>

<style scoped>
.restart-controls {
  margin-bottom: 16px;
}
.mt {
  margin-top: 12px;
}
.load-bars { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px 24px; }
.load-charts { margin-top: 18px; }
.chart-title { font-size: 13.5px; }
.load-head { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 6px; font-size: 13.5px; }
.load-table { width: 100%; margin-top: 16px; border-collapse: collapse; font-size: 13.5px; }
.load-table th, .load-table td { padding: 6px 8px; text-align: left; border-top: 1px solid var(--border); overflow-wrap: anywhere; }
.load-table th { border-top: 0; color: var(--muted); font-weight: 500; }
.load-table td:not(:first-child), .load-table th:not(:first-child) { text-align: right; white-space: nowrap; }
.load-note { margin: 12px 0 0; font-size: 12.5px; }
</style>
