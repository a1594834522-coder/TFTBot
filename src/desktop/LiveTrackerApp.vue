<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { liveTracker } from '../game/live-tracker';
import type { ReaderStatus } from '../recognition/status';
import { trackerShortcut } from './hud-hotkeys';

const status = shallowRef<ReaderStatus | null>(null);
const expanded = ref(true);
const pinned = ref<string[]>([]);
const cost = ref(0);
const selectedId = ref('');
const now = ref(Date.now());
const book = computed(() => liveTracker(status.value, pinned.value, now.value));
const filtered = computed(() => book.value.rows.filter(card => !cost.value || card.cost === cost.value));
const selected = computed(() => book.value.rows.find(card => card.id === selectedId.value));
const trackerStatus = computed(() => book.value.error || (book.value.boardOnly
  ? '已见持牌 · 备战席 '+book.value.benches+'/'+book.value.alive+' · '+Math.max(0,Math.floor((now.value-status.value!.lastFrameAt!)/1000))+' 秒前'
  : book.value.complete ? '剩余张数' : '正在同步全场棋盘'));
function count(card:typeof book.value.rows[number]){
  return book.value.boardOnly ? card.holders.reduce((sum,h)=>sum+h.copies,0) : card.remaining ?? '—';
}
const roster = computed(() => status.value?.tracker?.snapshot?.players.map(player => player.name).sort().join('|') ?? '');
let lastRoster = '';
watch(roster, (value) => {
  if (!value) return;
  if (lastRoster && lastRoster !== value) {
    pinned.value = [];
    selectedId.value = '';
  }
  lastRoster = value;
});

function togglePin(id: string) {
  pinned.value = pinned.value.includes(id) ? pinned.value.filter(value => value !== id)
    : pinned.value.length < 6 ? [...pinned.value, id] : pinned.value;
}
const collapse = () => window.tftDesktop.liveTracker('collapse');

const off: Array<() => void> = [];
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(async () => {
  off.push(window.tftDesktop.onReader(value => { status.value = value; }),
    window.tftDesktop.onLiveTracker(value => { expanded.value = value; }));
  timer = setInterval(() => { now.value = Date.now(); }, 1000);
  status.value = await window.tftDesktop.readerSnapshot();
  expanded.value = await window.tftDesktop.liveTracker('snapshot');
});
onUnmounted(() => { off.forEach(dispose => dispose()); clearInterval(timer); });
</script>

<template>
  <main class="live-tracker" data-live-tracker :data-expanded="expanded" :data-complete="book.complete">
    <header>
      <strong>记牌器</strong>
      <span v-if="!expanded && (book.error || book.boardOnly)" class="coverage" :title="trackerStatus">{{ trackerStatus }}</span>
      <span v-else-if="!expanded && !book.focus.length">{{ trackerShortcut }} 展开</span>
      <div v-if="!expanded" class="quick-list">
        <span v-for="card in book.focus" :key="card.id" :data-tracked-unit="card.id">
          <img :src="'./champions/'+card.id+'.png'" alt="" /> {{ card.name }} <b>{{ count(card) }}</b>
        </span>
      </div>
      <template v-else>
        <span class="coverage" :title="trackerStatus">{{ trackerStatus }}</span>
        <button class="collapse" type="button" @click="collapse">收起 {{ trackerShortcut }}</button>
      </template>
    </header>
    <template v-if="expanded">
      <nav aria-label="费用筛选">
        <button v-for="tier in [0, 1, 2, 3, 4, 5, 7]" :key="tier" type="button" :aria-pressed="cost === tier" @click="cost = tier">
          {{ tier ? tier + '费' : '全部' }}
        </button>
      </nav>
      <div class="grid">
        <button v-for="card in filtered" :key="card.id" :data-tracker-unit="card.id" class="entry" type="button"
                :aria-pressed="selectedId === card.id" :title="card.name" @click="selectedId = card.id">
          <img :src="'./champions/'+card.id+'.png'" alt="" />
          <span class="name">{{ card.name }}</span><b>{{ count(card) }}</b>
          <span v-if="card.tracked" class="pin-mark" aria-label="已置顶">◆</span>
        </button>
      </div>
      <section v-if="selected" class="detail" data-live-tracker-detail>
        <div class="detail-heading">
          <strong>{{ selected.name }}</strong>
          <span v-if="book.boardOnly">本方已见 {{ selected.own }} · 全场备战席 {{ book.benches }}/{{ book.alive }}</span>
          <span v-else>自有 {{ selected.own }} · 池中 {{ selected.remaining ?? '待同步' }}</span>
          <button type="button" :disabled="!selected.tracked && pinned.length >= 6" @click="togglePin(selected.id)">
            {{ selected.tracked ? '取消置顶' : '置顶' }}
          </button>
        </div>
        <span v-if="selected.availability">当前商店 {{ selected.availability.count }} 张</span>
        <span v-for="holder in selected.holders.filter(h => !h.local)" :key="holder.id">{{ holder.name }} ×{{ holder.copies }}</span>
      </section>
    </template>
  </main>
</template>

<style scoped>
.live-tracker{height:100%;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden;color:#f5efe3;background:#1c1b19ed;border:1px solid #c7ad7548;border-radius:8px;font:13px/1.35 "Segoe UI","Microsoft YaHei",sans-serif}
header{flex:0 0 40px;display:flex;align-items:center;gap:10px;padding:0 11px;white-space:nowrap}
header strong{color:#ffe4ac;font-size:13px}
header>span{font-size:11px;color:#c6baaa}
.coverage{min-width:0;overflow:hidden;text-overflow:ellipsis}
.quick-list{display:flex;min-width:0;flex:1;gap:9px;overflow:hidden;font-size:11px}
.quick-list span{overflow:hidden;text-overflow:ellipsis;flex:0 1 auto}
b{font-variant-numeric:tabular-nums;color:#ffdf9b}
button{color:inherit;background:#ffffff0a;border:1px solid #ffffff16;border-radius:4px;padding:4px 8px;font:inherit;cursor:pointer}
button:hover,button[aria-pressed=true]{background:#cfb37729;border-color:#cfb37777}
button:disabled{opacity:.45}
.collapse{margin-left:auto}
nav{padding:0 10px 7px;display:flex;gap:5px}
.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;align-content:start;overflow:auto;flex:1;min-height:36px;padding:0 10px 8px}
.entry{position:relative;display:grid;grid-template-columns:24px minmax(0,1fr) auto;align-items:center;gap:4px;min-height:32px;text-align:left;padding:3px 5px;font-size:12px}
.entry .name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.entry img,.quick-list img{width:24px;height:24px;border-radius:3px;object-fit:cover}
.quick-list img{width:16px;height:16px;vertical-align:middle}
.pin-mark{position:absolute;color:#e9be68;top:0;right:1px;font-size:7px}
.detail{display:flex;align-items:center;flex-wrap:wrap;gap:5px 10px;padding:8px 10px;border-top:1px solid #ffffff16;color:#cbc1b4;min-height:36px;font-size:11px}
.detail-heading{display:flex;align-items:center;gap:9px;width:100%}
.detail-heading strong{color:#f5efe3;font-size:13px}
.detail-heading button{margin-left:auto}
</style>
