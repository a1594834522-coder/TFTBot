<script setup lang="ts">
import {computed,shallowRef,onMounted,onUnmounted,ref} from 'vue';
import {highlightedCompUnits} from '../game/selected-comp';
import type {SelectedComp} from '../game/selected-comp';
import type {ReaderStatus} from '../recognition/status';
import GameAnchors from './GameAnchors.vue';
import BattleGameAnchors from './BattleGameAnchors.vue';
import type {BattleForecast} from '../game/battle-forecast';
const battle=shallowRef<BattleForecast|null>(null);
const status=shallowRef<ReaderStatus|null>(null),comp=shallowRef<SelectedComp|null>(null);
const size=ref({width:innerWidth,height:innerHeight});
const resize=()=>{size.value={width:innerWidth,height:innerHeight};};
const slots=computed(()=>comp.value?(status.value?.cards.shop??[]).flatMap((c,i)=>c&&highlightedCompUnits(comp.value).includes(c.id)?[i]:[]):[]);
const off:Array<()=>void>=[];
onMounted(async()=>{window.addEventListener('resize',resize);off.push(window.tftDesktop.onSelectedComp(c=>comp.value=c),window.tftDesktop.onReader(s=>status.value=s));comp.value=await window.tftDesktop.selectedComp();status.value=await window.tftDesktop.readerSnapshot();});
onMounted(async()=>{off.push(window.tftDesktop.onBattle(value=>battle.value=value));battle.value=await window.tftDesktop.battleSnapshot();});
onUnmounted(()=>{off.forEach(f=>f());window.removeEventListener('resize',resize);});
</script>
<template><GameAnchors :status="status" :width="size.width" :height="size.height" :highlighted-slots="slots"/><BattleGameAnchors :status="status" :forecast="battle"/></template>
