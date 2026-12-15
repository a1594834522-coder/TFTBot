<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import { createTrackerHoldings, trackerBook } from '../game/live-tracker';
import { shopAvailability } from '../game/shop-availability';
import { shopCatalog } from '../game/shop-mechanics';
import { unitPopularity } from '../game/unit-popularity';
import type { ReaderStatus } from '../recognition/status';
import { rerollShortcut, trackerShortcut } from './hud-hotkeys';
import type { RerollState } from './auto-reroll';
import { readerFreshMs } from '../game/reader-freshness';

const status = shallowRef<ReaderStatus | null>(null);
const expanded = ref(true);
const pinned = ref<string[]>([]);
const costs = [1, 2, 3, 4, 5, 7] as const;
const cost = ref<(typeof costs)[number]>(1);
const selectedId = ref('');
/** `now` drives the full tracker model and only moves on a new status or a freshness
 * deadline; `clock` ticks every second for the "N 秒前" label alone. */
const now = ref(Date.now());
const clock = ref(Date.now());
const readHoldings = createTrackerHoldings();
const holdings = computed(() => readHoldings(status.value, now.value));
const book = computed(() => trackerBook(holdings.value, pinned.value));
const byId = computed(() => new Map(book.value.rows.map(card => [card.id, card])));
const shopCount = computed(() => selectedId.value ? shopAvailability(status.value, selectedId.value, now.value)?.count : undefined);
const roll = shallowRef<RerollState>({ targets: [], phase: 'idle', hits: [], message: '' });
const active = computed(() => roll.value.phase !== 'idle');
const targetNames = computed(() => {
  const { targets, hits } = roll.value;
  return [...new Set(hits.length ? hits : targets)].map(id => {
    const count = hits.filter(hit => hit === id).length;
    const name = byId.value.get(id)?.name ?? '未知';
    return count > 1 ? name + ' ×' + count : name;
  }).join('、');
});
const rollLabel = computed(() => {
  const { phase, message, targets } = roll.value;
  if (phase === 'buying') return '等你买完 · ' + targetNames.value;
  if (phase === 'rolling') return '正在 D · ' + targetNames.value;
  return [message, targets.length ? targetNames.value : '右键选目标'].filter(Boolean).join(' · ');
});
const toggleTarget = (id: string) => window.tftDesktop.reroll('target', id);
const stopOrClear = () => window.tftDesktop.reroll(active.value ? 'stop' : 'clear');
let deadline: ReturnType<typeof setTimeout> | undefined;
function refresh() {
  clearTimeout(deadline); deadline = undefined;
  const value = status.value, t = Date.now(); now.value = t;
  if (!value) return;
  const boundary = (at: number, ttl: number) => at > t ? Math.ceil(at) : Math.floor(at + ttl) + 1;
  const next = [value.lastFrameAt != null ? boundary(value.lastFrameAt, readerFreshMs(value)) : NaN,
    value.cards.poolHoldings ? boundary(value.cards.poolHoldings.at, 12000) : NaN].filter(d => Number.isFinite(d) && d > t);
  if (next.length) deadline = setTimeout(refresh, Math.min(...next) - t);
}
watch(status, refresh);
const popularity = unitPopularity();
const ORDER_KEY = 'tftbot.tracker.order.v1';
function readOrder() {
  try {
    const value = JSON.parse(localStorage.getItem(ORDER_KEY) || '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}
const order = ref<string[]>(readOrder());
const dragId = ref('');
// Only user actions change rank. Keep live counts and shop updates out of this sort.
const ranked = computed(() => {
  const rank = new Map(order.value.map((id, index) => [id, index]));
  const pins = new Set(pinned.value);
  const fallback = (id: string) => rank.get(id) ?? Number.MAX_SAFE_INTEGER;
  return shopCatalog.map(card => card.character_id).sort((a, b) =>
    Number(pins.has(b)) - Number(pins.has(a)) || fallback(a) - fallback(b)
    || (popularity.get(b) ?? 0) - (popularity.get(a) ?? 0));
});
const costsById = new Map(shopCatalog.map(card => [card.character_id, card.cost]));
const visibleIds = computed(() => ranked.value.filter(id => costsById.get(id) === cost.value));
const filtered = computed(() => visibleIds.value.map(id => byId.value.get(id)!));
watch(expanded, () => { dragId.value = ''; });
function selectCost(tier: (typeof costs)[number]) {
  if (cost.value === tier) return;
  cost.value = tier;
  selectedId.value = '';
  dragId.value = '';
}
function dragStart(id: string, event: DragEvent) {
  dragId.value = id;
  if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', id); }
}
function dropOn(id: string) {
  const source = dragId.value;
  dragId.value = '';
  if (!source || source === id) return;
  const current = ranked.value;
  const next = [...order.value.filter(value => current.includes(value)), ...current.filter(value => !order.value.includes(value))];
  const from = next.indexOf(source), to = next.indexOf(id);
  if (from < 0 || to < 0) return;
  next.splice(from, 1);
  next.splice(to, 0, source);
  order.value = next;
  localStorage.setItem(ORDER_KEY, JSON.stringify(next));
}
const selected = computed(() => byId.value.get(selectedId.value));
const trackerStatus = computed(() => {
  const { error, complete, hasHoldings, boardOnly, benches, alive } = book.value;
  if (error) return error;
  if (complete) return '他人已拿';
  if (!hasHoldings) return '正在同步全场棋盘';
  const age = boardOnly ? " · " + Math.max(0, Math.floor((clock.value - status.value!.lastFrameAt!) / 1000)) + " 秒前" : "";
  return "他人已见 · 备战席 " + benches + "/" + alive + age;
});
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

const toolbar = ref<HTMLElement | null>(null);
const grid = ref<HTMLElement | null>(null);
const detail = ref<HTMLElement | null>(null);
let reportedHeight = 0;
watch([toolbar, grid, detail], ([bar, cards, selection], _, onCleanup) => {
  if (!bar || !cards) return;
  const parts = selection ? [bar, cards, selection] : [bar, cards];
  const observer = new ResizeObserver(() => {
    // Measure intrinsic content even when the window caps the scrolling area.
    const height = Math.ceil(parts.reduce((total, part) => total + part.getBoundingClientRect().height, 2));
    if (height === reportedHeight) return;
    reportedHeight = height;
    void window.tftDesktop.resizeLiveTracker(height);
  });
  parts.forEach(part => observer.observe(part, { box: 'border-box' }));
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });

const off: Array<() => void> = [];
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(async () => {
  off.push(window.tftDesktop.onReader(value => { status.value = value; }),
    window.tftDesktop.onReroll(value => { roll.value = value; }),
    window.tftDesktop.onLiveTracker(value => { expanded.value = value; }));
  timer = setInterval(() => { clock.value = Date.now(); }, 1000);
  roll.value = await window.tftDesktop.reroll('snapshot');
  status.value = await window.tftDesktop.readerSnapshot();
  expanded.value = await window.tftDesktop.liveTracker('snapshot');
});
onUnmounted(() => { off.forEach(dispose => dispose()); clearInterval(timer); clearTimeout(deadline); });
</script>

<template>
  <main class="live-tracker" data-live-tracker :data-expanded="expanded" :data-complete="book.complete">
    <div ref="toolbar" class="tracker-toolbar">
      <header>
        <strong>记牌器</strong>
        <span v-if="!expanded && (active || roll.message)" class="compact-roll" :data-phase="roll.phase">{{ rerollShortcut }} · {{ rollLabel }}</span>
        <span v-else-if="!expanded && (book.error || (!book.complete && book.hasHoldings))" class="coverage" :title="trackerStatus">{{ trackerStatus }}</span>
        <span v-else-if="!expanded && !book.focus.length">{{ trackerShortcut }} 展开</span>
        <div v-if="!expanded" class="quick-list">
          <span v-for="card in book.focus" :key="card.id" :data-tracked-unit="card.id">
            <img :src="'./champions/'+card.id+'.png'" alt="" /> {{ card.name }} <b :class="card.contest && 'contest-' + card.contest">{{ book.hasHoldings ? card.others : '—' }}</b>
          </span>
        </div>
        <template v-else>
          <span class="coverage" :title="trackerStatus">{{ trackerStatus }}</span>
          <button class="collapse" type="button" @click="collapse">收起 {{ trackerShortcut }}</button>
        </template>
      </header>
      <div v-if="expanded" class="roll-bar" :data-phase="roll.phase">
        <strong>自动 D</strong>
        <span role="status" :title="rollLabel">{{ rollLabel }}</span>
        <span class="shortcut">{{ rerollShortcut }}{{ active ? '' : ' 启动' }}</span>
        <button v-if="roll.targets.length" type="button" @click="stopOrClear">{{ active ? '停止' : '清空' }}</button>
      </div>
      <nav v-if="expanded" aria-label="费用筛选">
        <button v-for="tier in costs" :key="tier" type="button" :aria-pressed="cost === tier" @click="selectCost(tier)">
          {{ tier }}费
        </button>
      </nav>
    </div>
    <template v-if="expanded">
      <div :key="cost" class="grid-scroll">
        <div ref="grid" class="grid">
          <button v-for="card in filtered" :key="card.id" v-memo="[book.hasHoldings, card.others, card.tracked, card.name, card.contest, selectedId === card.id, dragId === card.id, roll.targets.includes(card.id)]" :data-tracker-unit="card.id" class="entry" type="button"
                  draggable="true" :class="[{ dragging: dragId === card.id }, card.contest && 'contest-' + card.contest]" :data-contest="card.contest ?? undefined"
                  @dragstart="dragStart(card.id, $event)" @dragend="dragId = ''" @dragover.prevent @drop.prevent="dropOn(card.id)"
                  :aria-pressed="selectedId === card.id" :title="card.name + ' · 右键切换自动 D 目标'" @click="selectedId = card.id" @contextmenu.prevent="toggleTarget(card.id)">
            <img :src="'./champions/'+card.id+'.png'" alt="" />
            <span class="name">{{ card.name }}</span><b>{{ book.hasHoldings ? card.others : '—' }}</b>
            <span v-if="card.tracked" class="pin-mark" aria-label="已置顶">◆</span>
            <span v-if="roll.targets.includes(card.id)" class="roll-mark" aria-label="自动 D 目标">D</span>
          </button>
        </div>
      </div>
      <section v-if="selected" ref="detail" class="detail" data-live-tracker-detail>
        <div class="detail-heading">
          <strong>{{ selected.name }}</strong>
          <span v-if="book.hasHoldings">自有 {{ selected.own }} · 他人{{ book.complete ? '已拿' : '已见' }} {{ selected.others }}</span>
          <span v-else>自有 待同步 · 他人 待同步</span>
          <button type="button" :disabled="!selected.tracked && pinned.length >= 6" @click="togglePin(selected.id)">
            {{ selected.tracked ? '取消置顶' : '置顶' }}
          </button>
          <button type="button" data-roll-target :aria-pressed="roll.targets.includes(selected.id)" @click="toggleTarget(selected.id)">
            {{ roll.targets.includes(selected.id) ? '移出自动 D' : '加入自动 D' }}
          </button>
        </div>
        <span v-if="shopCount">当前商店 {{ shopCount }} 张</span>
        <span v-for="holder in selected.holders.filter(h => !h.local)" :key="holder.id">{{ holder.name }} ×{{ holder.copies }}</span>
      </section>
    </template>
  </main>
</template>

<style scoped>
.live-tracker{height:100%;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden;color:#f5efe3;background:#1c1b19ed;border:1px solid #c7ad7548;border-radius:8px;font:13px/1.35 "Segoe UI","Microsoft YaHei",sans-serif}
.tracker-toolbar{flex:none}
header{height:40px;display:flex;align-items:center;gap:10px;padding:0 11px;white-space:nowrap}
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
.roll-bar{display:flex;align-items:center;gap:8px;height:28px;padding:0 8px;margin:0 10px 7px;border-radius:4px;font-size:11px;background:#ffffff09;color:#e1d6c2}
.roll-bar strong{color:#ffdf9b}
.roll-bar [role=status],.compact-roll{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.roll-bar [role=status]{flex:1}
.roll-bar .shortcut{color:#bdb29f}
.roll-bar button{padding:2px 7px}
[data-phase=rolling]{color:#a6e8b6}
[data-phase=buying]{color:#ffdf9b;background:#c9903726}
.compact-roll{flex:0 0 auto;max-width:68%;padding:3px;border-radius:3px}
.roll-mark{position:absolute;bottom:1px;left:2px;background:#98e1cd;color:#152a23;border-radius:3px;font:bold 10px/13px sans-serif;width:13px;text-align:center}
nav{padding:0 10px 7px;display:flex;gap:5px}
.grid-scroll{flex:1;min-height:0;overflow:auto}
.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;align-content:start;min-height:36px;padding:0 10px 8px}
.entry{position:relative;display:grid;grid-template-columns:24px minmax(0,1fr) auto;align-items:center;gap:4px;min-height:32px;text-align:left;padding:3px 5px;font-size:12px;cursor:grab}
.entry.dragging{opacity:.35}
.entry .name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.entry img,.quick-list img{width:24px;height:24px;border-radius:3px;object-fit:cover}
.quick-list img{width:16px;height:16px;vertical-align:middle}
/* Contest colours: others hold under 1/3 (pale green border only) / 1/3 / 2/3 of the pool (rounded down). */
.entry.contest-free,.entry.contest-light{border-color:#8fe0a37a}.quick-list b.contest-free,.quick-list b.contest-light{color:#a6e8b6}
.entry.contest-contested{border-color:#e8994a77}.entry.contest-contested b,.quick-list b.contest-contested{color:#f2a65a}
.entry.contest-heavy{border-color:#e0575788}.entry.contest-heavy b,.quick-list b.contest-heavy{color:#ef6b6b}
.pin-mark{position:absolute;color:#e9be68;top:0;right:1px;font-size:7px}
.detail{flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:5px 10px;padding:8px 10px;border-top:1px solid #ffffff16;color:#cbc1b4;min-height:36px;font-size:11px}
.detail-heading{display:flex;align-items:center;gap:9px;width:100%}
.detail-heading strong{color:#f5efe3;font-size:13px}
.detail-heading button:first-of-type{margin-left:auto}
</style>
