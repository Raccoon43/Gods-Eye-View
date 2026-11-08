<script setup>
import { onBeforeUnmount, ref, shallowRef } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { collectIntelRows } from '../../intelFeed.js';
import { useIntelFeedStore } from '../../stores/intelFeed.js';

// The merged event list inside Context: newest alerts from Earthquakes and the
// Events layers. It reads while open and refreshes every 30 s.
const { app } = storeToRefs(useIntelFeedStore());
const open = ref(false);
const rows = shallowRef([]);
let timer = null;

const refresh = () => {
  const link = app.value;
  rows.value = link ? collectIntelRows(link.readLayer) : [];
};
const onToggle = (event) => {
  open.value = event.target.open;
  clearInterval(timer);
  timer = null;
  if (!open.value) return;
  refresh();
  timer = setInterval(refresh, 30000);
};
onBeforeUnmount(() => clearInterval(timer));

const stamp = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const when = (ms) => (Number.isFinite(ms) ? stamp.format(ms) : '');
const fly = (row) => app.value?.flyTo(row.lat, row.lon);
</script>

<template>
  <details id="intel-feed" class="intel-feed" @toggle="onToggle">
    <summary>{{ t('INTEL FEED') }}<span v-if="open" class="intel-feed-count">{{ rows.length }}</span></summary>
    <p v-if="open && !rows.length" class="intel-feed-empty">{{ t('Turn on Earthquakes or an Events layer to list alerts here.') }}</p>
    <ul v-else class="intel-feed-list ui-scroll">
      <li v-for="row in rows" :key="row.key">
        <button type="button" class="intel-feed-row" :data-severity="row.severity" :disabled="row.lat == null || row.lon == null" @click="fly(row)">
          <strong>{{ row.title }}</strong>
          <small>{{ row.kind }}<template v-if="row.timeMs"> · {{ when(row.timeMs) }}</template></small>
        </button>
      </li>
    </ul>
  </details>
</template>

<style scoped>
.intel-feed { margin-top: 8px; border-top: 1px solid var(--glass-border); color: var(--text-primary); font: 11px/1.4 var(--font-mono); }
.intel-feed summary { padding: 8px 0; cursor: pointer; letter-spacing: 0.08em; }
.intel-feed-count { margin-inline-start: 8px; opacity: 0.7; }
.intel-feed-empty { margin: 0 0 8px; opacity: 0.75; }
.intel-feed-list { max-height: 50vh; margin: 0; padding: 0; overflow: auto; list-style: none; }
.intel-feed-row { display: block; width: 100%; min-height: 44px; padding: 6px 8px; border: 0; border-inline-start: 3px solid #8fa3b8; background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer; }
.intel-feed-row:disabled { cursor: default; }
.intel-feed-row:not(:disabled):hover, .intel-feed-row:focus-visible { background: var(--glass-bg); }
.intel-feed-row[data-severity='1'] { border-inline-start-color: #4fc3f7; }
.intel-feed-row[data-severity='2'] { border-inline-start-color: #ffa726; }
.intel-feed-row[data-severity='3'] { border-inline-start-color: #ef5350; }
.intel-feed-row strong, .intel-feed-row small { display: block; }
.intel-feed-row small { opacity: 0.7; }
</style>
