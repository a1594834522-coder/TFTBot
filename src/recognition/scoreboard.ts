import {z} from 'zod';
import type {ChampionPlacement,PlayerInfo,RosterEntry} from '../core/events';
import {aggregateChampions} from '../game/roster';
import {normalizeShopHero,isGeneratedUnit} from '../game/shop-mechanics';

// Original tft.node serializes scoreboard armies, including board and bench.
// Amumu 2.3.6+ keeps the same keys; numeric fields arrive as numbers but older
// diagnostic frames used strings, so both are accepted.
const int=(min:number,max:number)=>z.union([z.number(),z.string().regex(/^\d{1,3}$/).transform(Number)]).pipe(z.number().int().min(min).max(max));
const Unit=z.object({id:z.string().min(1).max(200),level:int(1,4),location:int(1,2).optional(),copies:int(1,27).optional()});
const Frame=z.object({players:z.array(z.object({index:int(0,7),champions:z.array(Unit).max(100)})).min(1).max(8)});
export const ScoreboardCalibration=z.object({version:z.literal(2),rosterKey:z.string().max(5000),localIndex:z.number().int().min(0).max(7)});
export type ScoreboardCalibration=z.infer<typeof ScoreboardCalibration>;
export const scoreboardRosterKey=(roster:RosterEntry[])=>JSON.stringify(roster.map(p=>[p.index,p.summoner,p.tag_line]));
function fingerprint(units:ChampionPlacement[]) {
  return aggregateChampions(units.filter(c=>!isGeneratedUnit(c.name)).map(c=>({...c,name:normalizeShopHero(c.name)})))
    .map(c=>`${c.name}:${c.copies}`).sort().join('|');
}
/** Keep the native copy count when present (a 4-star is 27 copies); otherwise
 * roster.copiesFromLevel derives it from the star level. */
const toUnits=(champions:z.infer<typeof Unit>[])=>champions.filter(c=>c.id!=='Sold'&&!isGeneratedUnit(c.id))
  .map(c=>({name:normalizeShopHero(c.id),level:c.level,...(c.copies?{num:c.copies}:{}),...(c.location?{area:c.location===1?'board' as const:'bench' as const}:{})}));
/** Parse one native frame without player identity, so a mid-match restart can
 * still feed board+bench counts until tft_roster arrives. */
export function parseScoreboard(value:unknown):Array<{index:number;champions:ChampionPlacement[]}>|null {
  const parsed=Frame.safeParse(value);
  return parsed.success?parsed.data.players.map(p=>({index:p.index,champions:toUnits(p.champions)})):null;
}
/** Scoreboard indices are display rows, which follow the order in tft_roster. */
export function mapScoreboard(value:unknown,roster:RosterEntry[]|null,own:ChampionPlacement[]|null,calibration?:ScoreboardCalibration|null) {
  return mapParsedScoreboard(parseScoreboard(value),roster,own,calibration);
}
export function mapParsedScoreboard(list:ReturnType<typeof parseScoreboard>,roster:RosterEntry[]|null,own:ChampionPlacement[]|null,calibration?:ScoreboardCalibration|null):{players:PlayerInfo[];calibration:ScoreboardCalibration;error?:undefined}|{players:null;error:string} {
  if(!list)return {players:null,error:'全场快照格式无效'};
  if(!roster?.length)return {players:null,error:'等待玩家列表和本方棋盘、备战席核对'};
  const indices=roster.map(p=>p.index);
  // A legacy single-player snapshot may carry the only player's roster index as its row number.
  const singleRow=roster.length===1 && list.length===1 && list[0].index===roster[0].index ? list[0].index : undefined;
  const rosterByRow=new Map(roster.map((p,row)=>[singleRow??row,p]));
  if(indices.some(i=>i===undefined)||new Set(indices).size!==roster.length||list.some(p=>!rosterByRow.has(p.index))||new Set(list.map(p=>p.index)).size!==list.length)return {players:null,error:'玩家索引缺失或重复'};
  const locals=[...rosterByRow].flatMap(([index,p])=>p.is_locale||String(p.localplayer)==='1'?[index]:[]);
  if(locals.length!==1)return {players:null,error:'正在确认本方玩家身份'};
  const [localIndex]=locals;
  const rosterKey=scoreboardRosterKey(roster);
  const calibrated=calibration?.rosterKey===rosterKey && calibration.localIndex===localIndex;
  const localArmy=list.find(p=>p.index===localIndex);
  const expected=own?.length?fingerprint(own):'';
  const matchesLocal=!!expected && !!localArmy && fingerprint(localArmy.champions)===expected;
  // The two feeds can disagree during a purchase or while the scoreboard reorders.
  // A known local army in a different row is positive evidence that this frame is out of order.
  const matchesAnother=!matchesLocal && !!expected && list.some(p=>p.index!==localIndex && fingerprint(p.champions)===expected);
  if(!localArmy || matchesAnother || !calibrated && !matchesLocal)return {players:null,error:'原生玩家索引尚未通过本方持牌核对'};
  const players=list.map(p=>{
    const r=rosterByRow.get(p.index)!;
    return {summoner:r.summoner,tag_line:r.tag_line,is_locale:p.index===localIndex,coverage:'full' as const,champions:p.champions};
  });
  return {calibration:{version:2,rosterKey,localIndex},players};
}

function boardSignature(champions:ChampionPlacement[]) {
  return champions.filter(c=>!isGeneratedUnit(c.name)).map(c=>`${normalizeShopHero(c.name)}:${c.level}`).sort().join('|');
}

/** With no ordered roster, match only boards that are unique in both feeds. */
export function matchScoreboardBoards(players:ReadonlyArray<{name:string;placements?:ChampionPlacement[]}>, rows:ReturnType<typeof parseScoreboard>) {
  const matches=new Map<string,ChampionPlacement[]>();
  if(!rows || new Set(rows.map(row=>row.index)).size!==rows.length)return matches;
  const boards=players.map(p=>({name:p.name,signature:boardSignature(p.placements??[])}));
  const armies=rows.map(row=>({champions:row.champions,signature:boardSignature(row.champions.filter(c=>c.area==='board'))}));
  for(const {name,signature} of boards){
    if(!signature || boards.filter(p=>p.signature===signature).length!==1)continue;
    const matching=armies.filter(row=>row.signature===signature);
    if(matching.length===1 && matching[0].champions.every(c=>c.area!==undefined))matches.set(name,matching[0].champions);
  }
  return matches;
}
