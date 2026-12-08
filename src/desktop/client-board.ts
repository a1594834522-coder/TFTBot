import fs from 'node:fs/promises';
import {watch,type FSWatcher} from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import { buildSnapshot } from '../game/roster';
import { freshReader } from '../game/shop-availability';
import { clientBattleMaxAge, freshClientBattle } from '../game/battle-forecast';
import type { ReaderStatus } from '../recognition/status';

const unit = z.object({
  championName: z.string().min(1), starLevel: z.number().int().min(1).max(4),
  itemNames: z.array(z.string()).max(10),
});
const player = z.object({
  riotIdGameName: z.string().min(1), riotIdTagLine: z.string().min(1),
  health: z.number().finite(), boardPieces: z.array(unit).max(32),
});
const stats = z.object({
  gameId: z.union([z.string(),z.number().int().safe()]), statsBlock: z.object({
    setCoreName: z.literal('TFTSet19'), players: z.array(player).length(8),
  }),
});

const LOCAL_ID=/RGIOPIdentity: Received an updated game name\/tag line: ([^\r\n]+)/g;
const GAME_ID=/RGIOPRms: Received RMS[^\r\n]*?'teambuilder\/v1\/tbdGameDtoV1\/tft'[^\r\n]*?payload '\{[^\r\n]*?"gameId":(\d+)/g;
export interface ClientLogIdentity { local?: string; game?: string }
/** Latest local Riot ID and game id in a log fragment; missing values keep `previous`. */
export function clientLogIdentity(log: string, previous: ClientLogIdentity = {}): ClientLogIdentity {
  return {
    local: [...log.matchAll(LOCAL_ID)].at(-1)?.[1].trim() ?? previous.local,
    game: [...log.matchAll(GAME_ID)].at(-1)?.[1] ?? previous.game,
  };
}
export function readClientBoard(value: unknown, log: string | ClientLogIdentity, at: number, frames: number): ReaderStatus | null {
  const result = stats.safeParse(value);
  if (!result.success) return null;
  const { local, game } = typeof log === 'string' ? clientLogIdentity(log) : log;
  if (!local || game !== String(result.data.gameId)) return null;
  const players = result.data.statsBlock.players.map(p => ({
    summoner:p.riotIdGameName, tag_line:p.riotIdTagLine, health:p.health,
    is_locale:p.riotIdGameName+'#'+p.riotIdTagLine===local,
    coverage:'partial' as const,
    champions:p.boardPieces.map(c=>({name:c.championName,level:c.starLevel,items:c.itemNames,area:'board' as const})),
  }));
  if(players.filter(p=>p.is_locale).length!==1 || new Set(players.map(p=>p.summoner+'#'+p.tag_line)).size!==8) return null;
  return {
    transport:'client-stats', matchId:game, phase:'receiving', message:'客户端场上快照 · 备战席待同步',
    testMode:false, frames, lastFrameAt:at, tracker:{revision:frames,snapshot:buildSnapshot(players,players)},
    clientBattle:{at,boards:Object.fromEntries(players.map(p=>[`${p.summoner}#${p.tag_line}`,p.champions]))},
    cards:{shop:[],augments:[],pickedAugment:null,shopReady:false,augmentsReady:false,round:null},
  };
}

/** Replace both areas for each verified player together. Mixing the two sides
 * of a board-to-bench move from different snapshots can count a unit twice. */
export function combineClientBoard(frame:ReaderStatus,native:ReaderStatus):ReaderStatus {
  const fallback={...frame,gameBounds:native.gameBounds};
  if(frame.matchId && native.matchId && frame.matchId!==native.matchId)return fallback;
  const lobby=frame.tracker?.snapshot?.players;
  const other=native.tracker?.snapshot?.players;
  const clientLocal=lobby?.find(player=>player.isLocal);
  const nativeLocal=other?.find(player=>player.isLocal);
  const nativeFresh=freshReader(native);
  // Client statistics supply board positions. The live offer is a separate native event.
  if(nativeFresh && (!clientLocal || !nativeLocal || clientLocal.name===nativeLocal.name)){
    const {augments,augmentsReady,round}=native.cards;
    fallback.cards={...frame.cards,augments,augmentsReady,round};
  }
  const board=native.cards.scoreboardPlayers;
  // A restart during a match misses tft_roster, so the native frame has no
  // identities. Client stats lists players in scoreboard-index order; merge the
  // bench-inclusive native armies onto those identities.
  const nativeComplete=!!other?.length && other.every(p=>p.coverage==='full');
  if(!nativeComplete && lobby?.length && board?.length===lobby.length && board.every((p,i)=>p.index===i)){
    const players=lobby.map((p,i)=>({summoner:p.summoner,tag_line:p.tagLine,health:p.health,is_locale:!!p.isLocal,index:i,coverage:'full' as const,champions:board[i].champions}));
    return {...fallback,phase:'receiving',message:'客户端身份 · 全场棋盘与备战席',lastFrameAt:native.scoreboard?.lastFrameAt??fallback.lastFrameAt,scoreboard:native.scoreboard,tracker:{revision:(native.tracker?.revision??0)+(frame.tracker?.revision??0),snapshot:buildSnapshot(players,players)}};
  }
  if(!lobby || !other || !nativeFresh || other.length!==lobby.length)return fallback;
  const byName=new Map(other.map(p=>[p.name,p]));
  if(byName.size!==lobby.length || !lobby.every(p=>byName.has(p.name)))return fallback;
  const complete=other.filter(p=>p.coverage==='full' && p.placements &&
    p.placements.every(u=>u.area==='board'||u.area==='bench'||Number.isInteger(u.position)));
  if(!complete.length)return fallback;
  if(lobby.every(p=>p.health<=0||complete.some(v=>v.name===p.name)))return {...native,clientBattle:frame.clientBattle};
  const full=new Map(complete.map(p=>[p.name,p]));
  const players=lobby.map(p=>({
    summoner:p.summoner,tag_line:p.tagLine,health:p.health,is_locale:!!p.isLocal,
    champions:(full.get(p.name)??p).placements??[],coverage:full.has(p.name)?'full' as const:'partial' as const,
  }));
  return {...fallback,tracker:{revision:native.tracker!.revision+frame.tracker!.revision,snapshot:buildSnapshot(players,players)}};
}

export function createClientBoardReader(directory:string, changed:()=>void) {
  const file = path.join(directory,'TFTEoGStats.json');
  const gameLog=path.join(directory,'TFT.log');
  let frame:ReaderStatus|null=null, lastWrite=0, frames=0, busy=false, closed=false;
  let fight:ReaderStatus['fight'], phaseBusy=false, logSize=-1;
  // TFT.log grows to many MB per session; scan only the bytes appended since the
  // last read instead of reading and regex-scanning the whole file every round.
  let identity:ClientLogIdentity={}, scannedTo=0, carry='', decoder=new StringDecoder('utf8');
  async function scanIdentity(){
    const log=await fs.open(gameLog,'r');
    try{
      const {size}=await log.stat();
      if(size<scannedTo){identity={};scannedTo=0;carry='';decoder=new StringDecoder('utf8');}
      while(scannedTo<size){
        const bytes=Buffer.alloc(Math.min(4*1024*1024,size-scannedTo));
        const {bytesRead}=await log.read(bytes,0,bytes.length,scannedTo);
        if(!bytesRead)break;
        scannedTo+=bytesRead;
        const text=carry+decoder.write(bytes.subarray(0,bytesRead)),end=text.lastIndexOf('\n');
        // Keep a partial last line for the next chunk (bounded, lines are short).
        carry=end<0?text.slice(-65536):text.slice(end+1).slice(-65536);
        if(end>=0)identity=clientLogIdentity(text.slice(0,end),identity);
      }
    }finally{await log.close();}
    return carry?clientLogIdentity(carry,identity):identity;
  }
  async function pollPhase(){
    if(closed||phaseBusy||!frame)return;
    const current=frame;
    phaseBusy=true;
    try{
      const log=await fs.open(gameLog,'r');
      try{
        const {size}=await log.stat();
        if(size===logSize)return;
        const rotated=size<logSize;
        const start=Math.max(0,size-65536);
        const bytes=Buffer.alloc(size-start);
        const read=await log.read(bytes,0,bytes.length,start);
        if(closed||frame?.matchId!==current.matchId)return;
        const text=bytes.subarray(0,read.bytesRead).toString('utf8');
        const matchId=clientLogIdentity(text).game;
        if(rotated || matchId && matchId!==current.matchId){
          frame=null;lastWrite=0;fight=undefined;logSize=-1;changed();return;
        }
        logSize=size;
        const next=clientFightPhase(text);
        if(!closed && next && next.at!==fight?.at){fight=next;changed();}
      }finally{await log.close();}
    }catch{/* The client rotates the log between sessions. */}
    finally{phaseBusy=false;}
  }
  let watcher:FSWatcher|undefined;
  try {
    watcher=watch(directory,(_event,name)=>{
      if(name?.toString().toLowerCase()==='tfteogstats.json')void poll();
      if(name?.toString().toLowerCase()==='tft.log')void pollPhase();
    });
    watcher.on('error',()=>watcher?.close());
  }catch{/* The game may create its log directory after the assistant starts. */}
  async function poll() {
    if(busy || closed)return;
    busy=true;
    try {
      const stat=await fs.stat(file);
      if(stat.mtimeMs===lastWrite || stat.size>1024*1024 || Date.now()-stat.mtimeMs>clientBattleMaxAge)return;
      const [json,log]=await Promise.all([fs.readFile(file,'utf8'),scanIdentity()]);
      const next=readClientBoard(JSON.parse(json),log,stat.mtimeMs,frames+1);
      if(closed)return;
      if(frame?.matchId!==next?.matchId){fight=undefined;logSize=-1;}
      frame=next;
      if(next){lastWrite=stat.mtimeMs;frames++;}
      changed();
    }catch{/* The client may be replacing either file. Retry on the next poll. */}
    finally{busy=false;}
  }
  const timer=setInterval(()=>{void poll();void pollPhase();},250);
  void poll();
  return {
    apply(native:ReaderStatus):ReaderStatus {
      if(native.testMode || native.phase==='stopped' || !frame)return native;
      const now=Date.now(),activeFight=fight && now-fight.at<120000 ? fight : undefined;
      if(freshReader(frame,now))return {...combineClientBoard(frame,native),matchId:frame.matchId,fight:activeFight};
      // Past the tracker window, retain only equipment from the confirmed lobby.
      const current=native.tracker?.snapshot?.players;
      const previous=frame.tracker?.snapshot?.players;
      if(!freshClientBattle(frame.clientBattle,now) || !current || !previous || current.length!==previous.length
        || (native.matchId && native.matchId!==frame.matchId)
        || !current.every(p=>previous.some(q=>q.name===p.name && !!q.isLocal===!!p.isLocal)))return native;
      return {...native,clientBattle:frame.clientBattle,matchId:frame.matchId,fight:activeFight};
    },
    dispose(){closed=true;watcher?.close();clearInterval(timer);},
  };
}

export function clientFightPhase(log:string):ReaderStatus['fight'] {
  const match=[...log.matchAll(/^\[(\d{4})\.(\d\d)\.(\d\d)-(\d\d)\.(\d\d)\.(\d\d):(\d{3})\][^\r\n]*?Scheduled phase garbage collection[^\r\n]*?Phase\[ETFTPhaseType::(PlanningDeparture|CombatDeparture|DraftDeparture)\]/gm)].at(-1);
  if(!match)return undefined;
  const [,year,month,day,hour,minute,second,ms,phase]=match;
  return {active:phase==='PlanningDeparture',at:Date.UTC(+year,+month-1,+day,+hour,+minute,+second,+ms)};
}
