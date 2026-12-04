<script setup lang="ts">
import { onMounted,onUnmounted,shallowRef,ref } from 'vue';
import type {SelectedComp} from '../game/selected-comp';
import type {ReaderStatus} from '../recognition/status';
import CompanionOverlay from './CompanionOverlay.vue';
import type {BattleForecast} from '../game/battle-forecast';
const battle=shallowRef<BattleForecast|null>(null);
const comp=shallowRef<SelectedComp|null>(null),status=shallowRef<ReaderStatus|null>(null);
const state=ref({visible:true,locked:false,collapsed:false});
const off:Array<()=>void>=[];
async function action(a:Parameters<typeof window.tftDesktop.overlay>[0]){state.value=await window.tftDesktop.overlay(a);}
onMounted(async()=>{off.push(window.tftDesktop.onBattle(value=>battle.value=value));battle.value=await window.tftDesktop.battleSnapshot();});
onMounted(async()=>{off.push(window.tftDesktop.onSelectedComp(c=>comp.value=c),window.tftDesktop.onReader(s=>status.value=s),window.tftDesktop.onOverlay(s=>state.value=s));comp.value=await window.tftDesktop.selectedComp();status.value=await window.tftDesktop.readerSnapshot();await action('snapshot');});
onUnmounted(()=>off.forEach(f=>f()));
</script>
<template><CompanionOverlay :comp="comp" :status="status" :state="state" :battle="battle" @action="action"/></template>
