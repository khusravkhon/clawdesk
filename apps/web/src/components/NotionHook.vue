<script setup lang="ts">
// "Only what changed" (data sources screen): Notion reports changed pages to the panel, and a scheduled run reads
// those instead of everything. The subscription itself is made by the owner in Notion; there is no API for it.
import type { NotionHookDto } from "@clawdesk/shared";
import { Copy } from "@lucide/vue";
import { NButton, NInput, NPopconfirm, useMessage } from "naive-ui";
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { api, ApiError } from "../api/client";
import { formatRelative } from "../format";

const { t, locale } = useI18n();
const message = useMessage();
const hook = ref<NotionHookDto | null>(null);
const busy = ref(false);
const on = computed(() => (hook.value?.enabled ? hook.value : null));
const task = computed(() => (on.value ? t("sources.notion.hook.task", {
  read: `curl -s ${on.value.agentUrl}`,
  confirm: `curl -s -X POST -H 'content-type: application/json' -d '{"until": UNTIL}' ${on.value.agentUrl}`,
}) : ""));

async function run(action: () => Promise<NotionHookDto>): Promise<void> {
  busy.value = true;
  try { hook.value = await action(); }
  catch (e) { message.error(e instanceof ApiError ? e.body.message : String(e)); }
  finally { busy.value = false; }
}
const enable = () => run(api.sources.enableNotionHook);
const disable = () => { void run(api.sources.disableNotionHook); };
async function copyText(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); message.success(t("sources.notion.hook.copied")); }
  catch { message.error(t("sources.notion.hook.copyFailed")); }
}

// The token and the first event arrive while the owner is in Notion's settings.
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  void run(api.sources.notionHook);
  timer = setInterval(() => { if (on.value && !on.value.verified) api.sources.notionHook().then((h) => { hook.value = h; }, () => {}); }, 5_000);
});
onUnmounted(() => clearInterval(timer));
</script>

<template>
  <div v-if="hook" class="hook">
    <h3>{{ t("sources.notion.hook.title") }}</h3>
    <p class="hint">{{ t("sources.notion.hook.about") }}</p>
    <n-button v-if="!on" size="small" type="primary" :loading="busy" @click="enable">{{ t("sources.notion.hook.enable") }}</n-button>
    <template v-else>
      <p v-if="on.verified" class="state">{{ t("sources.notion.hook.working", { n: on.waiting, when: on.lastEventAt ? formatRelative(on.lastEventAt, locale) : "—" }) }}</p>
      <ol v-else>
        <li>{{ t("sources.notion.hook.step1") }} <a href="https://www.notion.so/profile/integrations" target="_blank" rel="noopener">notion.so/profile/integrations</a></li>
        <li>
          {{ t("sources.notion.hook.step2") }}
          <span class="row"><n-input :value="on.url" readonly size="small" :aria-label="t('sources.notion.hook.address')" /><n-button size="small" secondary :aria-label="t('sources.notion.hook.copyAddress')" @click="copyText(on.url)"><template #icon><copy :size="14" /></template></n-button></span>
        </li>
        <li>
          {{ t("sources.notion.hook.step3") }}
          <span v-if="on.token" class="row"><n-input :value="on.token" readonly size="small" type="password" show-password-on="click" :aria-label="t('sources.notion.hook.token')" /><n-button size="small" secondary :aria-label="t('sources.notion.hook.copyToken')" @click="copyText(on.token)"><template #icon><copy :size="14" /></template></n-button></span>
          <span v-else class="hint">{{ t("sources.notion.hook.waitingToken") }}</span>
        </li>
        <li>{{ t("sources.notion.hook.step4") }}</li>
      </ol>
      <p class="hint">{{ t("sources.notion.hook.taskAbout") }}</p>
      <n-input :value="task" type="textarea" readonly :autosize="{ minRows: 3, maxRows: 8 }" :aria-label="t('sources.notion.hook.taskAbout')" />
      <div class="row">
        <n-button size="small" secondary @click="copyText(task)"><template #icon><copy :size="14" /></template>{{ t("sources.notion.hook.copyTask") }}</n-button>
        <n-popconfirm @positive-click="disable">
          <template #trigger><n-button size="small" quaternary :loading="busy">{{ t("sources.notion.hook.disable") }}</n-button></template>
          {{ t("sources.notion.hook.confirmDisable") }}
        </n-popconfirm>
      </div>
    </template>
  </div>
</template>

<style scoped>
.hook { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--border-subtle); display: flex; flex-direction: column; gap: 10px; align-items: flex-start; }
h3 { margin: 0; font-size: 14px; font-weight: 600; }
.hint { margin: 0; font-size: 12.5px; color: var(--muted); }
.state { margin: 0; font-size: 13px; }
ol { margin: 0; padding-left: 20px; display: grid; gap: 10px; font-size: 13px; width: 100%; box-sizing: border-box; }
.row { display: flex; gap: 8px; align-items: center; margin-top: 4px; }
</style>
