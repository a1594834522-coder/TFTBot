<script setup lang="ts">
import { computed, onMounted, onUnmounted, shallowRef } from 'vue';
import type { BattleForecast } from '../game/battle-forecast';
import type { ReaderStatus } from '../recognition/status';
import BattleGameAnchors from './BattleGameAnchors.vue';
import GameAnchors from './GameAnchors.vue';

const status = shallowRef<ReaderStatus | null>(null);
const forecast = shallowRef<BattleForecast | null>(null);
const hasAugments = computed(() => status.value?.phase === 'receiving' && status.value.cards.augments.some(Boolean));
const off: Array<() => void> = [];
onMounted(async () => {
  off.push(window.tftDesktop.onReader(value => { status.value = value; }),
    window.tftDesktop.onBattle(value => { forecast.value = value; }));
  status.value = await window.tftDesktop.readerSnapshot();
  forecast.value = await window.tftDesktop.battleSnapshot();
});
onUnmounted(() => off.forEach(dispose => dispose()));
</script>

<template>
  <BattleGameAnchors :status="status" :forecast="forecast" :show-headline="false" :right-strip="!hasAugments" />
  <GameAnchors v-if="hasAugments" :status="status" />
</template>
