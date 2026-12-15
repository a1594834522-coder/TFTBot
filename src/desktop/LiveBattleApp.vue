<script setup lang="ts">
import { computed, onMounted, onUnmounted, shallowRef } from 'vue';
import type { BattleForecast } from '../game/battle-forecast';
import type { ReaderStatus } from '../recognition/status';
import BattleGameAnchors from './BattleGameAnchors.vue';
import GameAnchors from './GameAnchors.vue';

const status = shallowRef<ReaderStatus | null>(null);
const forecast = shallowRef<BattleForecast | null>(null);
const hasAugments = computed(() => status.value?.phase === 'receiving' && status.value.cards.augments.some(Boolean));
const viewport = shallowRef({ width: innerWidth, height: innerHeight });
function onResize() { viewport.value = { width: innerWidth, height: innerHeight }; }
const shop = computed(() => {
  const { rerollSlots, gameBounds } = status.value ?? {};
  if (!rerollSlots?.length || hasAugments.value) return;
  const { width, height } = gameBounds ?? viewport.value;
  return { width, height, highlightedSlots: rerollSlots };
});
const off: Array<() => void> = [];
onMounted(async () => {
  window.addEventListener('resize', onResize);
  off.push(() => window.removeEventListener('resize', onResize));
  off.push(window.tftDesktop.onReader(value => { status.value = value; }),
    window.tftDesktop.onBattle(value => { forecast.value = value; }));
  status.value = await window.tftDesktop.readerSnapshot();
  forecast.value = await window.tftDesktop.battleSnapshot();
});
onUnmounted(() => off.forEach(dispose => dispose()));
</script>

<template>
  <BattleGameAnchors :status="status" :forecast="forecast" :show-headline="false" :right-strip="!hasAugments && !shop" />
  <GameAnchors v-if="hasAugments || shop" class="live-anchors" :status="status" :shop="shop" />
</template>

<style scoped>
.live-anchors :deep(.shop-target-outlines .highlight) {
  position: relative;
  border: 3px solid #75ffdb;
  box-shadow: 0 0 0 1px #092b27, 0 0 10px #28ffbdad, inset 0 0 12px #25efb56b;
}
.live-anchors :deep(.shop-target-outlines .highlight)::before {
  content: '';
  position: absolute;
  left: 50%;
  top: -14px;
  transform: translateX(-50%);
  border: 9px solid transparent;
  border-top: 10px solid #75ffdb;
  filter: drop-shadow(0 1px 2px #041b18);
}
</style>
