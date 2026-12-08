<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref,watch} from 'vue';
import type {ReaderStatus} from '../recognition/status';
import type {BattleForecast} from '../game/battle-forecast';
import {freshReader,readerFreshMs} from '../game/reader-freshness';
import {threeStarAlerts} from '../game/three-star-alerts';
/** `rightStrip`: the window covers only the right edge of the game at full game height
 * (live HUD), so horizontal positions are measured from the right in game-height units. */
const props=withDefaults(defineProps<{status:ReaderStatus|null;forecast:BattleForecast|null;showHeadline?:boolean;rightStrip?:boolean}>(),{showHeadline:true,rightStrip:false});
const now=ref(Date.now());
// Re-render only when a status arrives or when the next freshness deadline passes,
// instead of a fixed 350 ms tick for the window's whole life.
let timer:ReturnType<typeof setTimeout>|undefined;
function schedule(){
  clearTimeout(timer);timer=undefined;
  const status=props.status,t=Date.now();now.value=t;
  if(!status)return;
  const deadlines=[status.opponentVision?status.opponentVision.at+6000:NaN,status.lastFrameAt!=null?status.lastFrameAt+readerFreshMs(status):NaN]
    .filter(deadline=>Number.isFinite(deadline)&&deadline>t);
  if(deadlines.length)timer=setTimeout(schedule,Math.min(...deadlines)-t+1);
}
watch(()=>props.status,schedule);
onMounted(schedule);
onUnmounted(()=>clearTimeout(timer));
const rows=computed(()=>{
  const status=props.status,vision=status?.opponentVision;
  const clock=Math.max(now.value,Date.now());
  if(!vision||vision.round!==status.cards.round||clock-vision.at>6000)return [];
  if(status.phase&&!freshReader(status,clock))return [];
  const alive=status.tracker?.snapshot?.players.filter(p=>p.health>0&&!p.isLocal);
  return alive ? vision.rows.filter(row=>alive.some(player=>player.name===row.id)) : vision.rows;
});
const current=computed(()=>props.forecast?.phase==='ready'&&props.forecast.round===props.status?.cards.round);
const nextKnown=computed(()=>current.value&&props.forecast?.weightSource!=='uniform'&&!!props.status?.opponentVision?.candidates.length);
const pct=(n:number)=>Math.round(n*100)+'%';
/** Game width / height; without native bounds the game is the fullscreen display. */
const aspect=computed(()=>{const b=props.status?.gameBounds;return b&&b.height>0?b.width/b.height:typeof screen!=='undefined'&&screen.height>0?screen.width/screen.height:16/9;});
function place(o:{x?:number;y:number}){
  if(!props.rightStrip)return {top:(o.y*100)+'%',left:o.x===undefined?undefined:(o.x*100)+'%'};
  // Distance from the game's right edge: (1-x)·width = (1-x)·aspect·height = (1-x)·aspect·100vh.
  return {top:(o.y*100)+'%',right:(((o.x===undefined?.054:1-o.x)*aspect.value*100).toFixed(3))+'vh'};
}
const chance=computed(()=>!nextKnown.value?'—':props.forecast?.winRate!=null?pct(props.forecast.winRate):pct(props.forecast!.lower)+'–'+pct(props.forecast!.upper));
const alerts=computed(()=>new Map((props.status?.tracker?.snapshot?.players??[])
  .map(player=>[player.name,threeStarAlerts(player)])));
const opponents=computed(()=>rows.value.map(row=>{
  const prediction=current.value?props.forecast!.opponents.find(opponent=>opponent.id===row.id):undefined;
  return {...row,winRate:prediction?.winRate??null,approximate:!!prediction?.gaps.length,
    alerts:alerts.value.get(row.id)??[],
    candidate:props.status!.opponentVision!.candidates.includes(row.id)};
}));
</script>
<template>
  <div v-if="opponents.length" class="battle-anchors" data-battle-game-anchors>
    <div v-if="showHeadline && nextKnown" class="battle-next" data-next-fight-chance :data-source="forecast?.weightSource"><b>{{ chance }}</b></div>
    <div v-for="o in opponents" :key="o.id" class="battle-player"
      :class="{candidate:o.candidate, anchored:o.x!==undefined, strip:rightStrip}"
      :style="place(o)" :data-player-winrate="o.id">
      <span v-for="alert in o.alerts" :key="alert.id" class="three-star-alert" :class="{urgent:alert.copies>=8}"
        :data-three-star-alert="alert.id" :data-copies="alert.copies" :aria-label="`${alert.name}追三星，${alert.partial?'至少':''}${alert.copies}张`">
        <img :src="'./champions/'+alert.id+'.png'" alt="" />
        <b>{{ alert.partial ? '≥' : '' }}{{ alert.copies }}/9</b>
      </span>
      <b class="win-rate">{{ o.winRate===null?'—':(o.approximate?'≈':'')+pct(o.winRate) }}</b>
    </div>
  </div>
</template>
<style scoped>
.battle-anchors{position:absolute;inset:0;pointer-events:none;color:#eee6d8;font-family:'Segoe UI','Microsoft YaHei',sans-serif;font-variant-numeric:tabular-nums;text-shadow:0 1px 3px #000c,0 0 5px #0008}.battle-next{position:absolute;top:6.8%;left:50%;transform:translateX(-50%);white-space:nowrap}.battle-next b{font-size:clamp(25px,2.5vh,36px);font-weight:600;line-height:1.15;letter-spacing:.3px}.battle-player{position:absolute;right:5.4%;transform:translateY(12px);color:#ddd7cb;line-height:1.2;white-space:nowrap}.battle-player b{font-size:clamp(17px,1.65vh,24px);font-weight:600}.battle-player.candidate{color:#f0dec0}
.battle-player{display:flex;align-items:center;gap:4px;translate:calc(-1 * clamp(24px, 3vh, 48px))}
.battle-player.anchored{right:auto;transform:translate(-100%,-50%)}
.battle-player.anchored.strip{transform:translateY(-50%)}
.battle-player.anchored .win-rate{padding:2px 5px;border:1px solid #c7ad7548;border-radius:4px;background:#181715e8;color:#ffe4ac;font-size:clamp(11px,1.3vh,18px)}
.battle-player .three-star-alert{display:inline-flex;align-items:center;gap:4px;padding:2px 5px 2px 2px;border:1px solid #e99b4f;border-radius:4px;background:#3b2416f2;color:#ffd398}
.battle-player .three-star-alert.urgent{border-color:#f8786d;background:#461f1ef2;color:#ffada4}
.three-star-alert img{width:clamp(16px,1.5vh,22px);aspect-ratio:1;border-radius:2px;object-fit:cover}
.battle-player .three-star-alert b{font-size:clamp(11px,1.25vh,17px)}
</style>
