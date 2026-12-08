import path from 'node:path';
import {loadBattleModel,modelBoardGaps} from '../decision/battle-model';
import {encodeBattleBoard} from '../game/battle-model-encoding';
import {aggregateBattleForecast,emptyBattleForecast,type BattleRequest} from '../game/battle-forecast';

/** Single-fight forecast only. Cross-comp decision search is archived (docs/archive/decision-assist). */
type Work={id:number;request:BattleRequest|null};
let runtime:Awaited<ReturnType<typeof loadBattleModel>>|null=null,loadError:string|null=null;
let pending:Work|null=null,latest:Work|null=null,running=false;
function evaluate({request:raw}:Work){
  const model=runtime;
  if(!raw)return emptyBattleForecast();
  if(!model)return {...emptyBattleForecast(loadError?'胜率模型加载失败：'+loadError:'胜率模型加载中'),phase:loadError?'error' as const:'loading' as const,round:raw.round,weightSource:raw.weightSource};
  try{
    const request:BattleRequest={...raw,targets:raw.targets.map(t=>{
      if(!t.board)return t;
      return encodeBattleBoard(t.board,model.lookup,'opponent').unknown.length?{...t,board:null,gaps:[...t.gaps,'模型特征未覆盖']}:{...t,gaps:[...new Set([...t.gaps,...modelBoardGaps(t.board,model.lookup)])]};
    })};
    const local=encodeBattleBoard(request.local,model.lookup,'player');
    if(local.unknown.length)throw new Error('本方模型特征未覆盖：'+local.unknown.join('、'));
    request.localGaps=[...new Set([...request.localGaps,...modelBoardGaps(request.local,model.lookup)])];
    const valid=request.targets.filter(t=>t.board),rates:Record<string,number>={};
    try{
      const result=model.predictCachedBatch(valid.map(t=>({player:request.local,opponent:t.board!})));
      valid.forEach((t,i)=>{rates[t.id]=result[i].winRate;});
    }catch{
      // One unusable opponent board must not blank every other opponent: retry one by one.
      for(const t of valid){
        try{rates[t.id]=model.predictCachedBatch([{player:request.local,opponent:t.board!}])[0].winRate;}
        catch{request.targets=request.targets.map(x=>x.id===t.id?{...x,board:null,gaps:[...x.gaps,'模型预测异常']}:x);}
      }
    }
    return aggregateBattleForecast(request,rates,model.version);
  }catch(error){return {...emptyBattleForecast((error as Error).message),phase:'error' as const};}
}
function run(){
  if(running)return;running=true;
  try{while(pending){const work=pending;pending=null;process.parentPort?.postMessage({type:'result',id:work.id,forecast:evaluate(work)});}}
  finally{running=false;}
}
process.parentPort?.on('message',event=>{
  const data=event.data;
  if(data==='stop'){runtime?.dispose();process.exit(0);}
  if(data?.type==='evaluate'&&Number.isSafeInteger(data.id)){latest={id:data.id,request:data.request??null};pending=latest;run();}
});
loadBattleModel(path.join(__dirname,'metatft-model')).then(value=>{
  // Warm the CPU kernels before the first real board so the first forecast is not the slow one.
  if(!latest){try{value.predictBatch([{player:{units:[],augments:[]},opponent:{units:[],augments:[]}}]);}catch{/* warm-up is best effort */}}
  runtime=value;process.parentPort?.postMessage({type:'ready',version:runtime.version});if(latest)pending=latest;run();
}).catch(error=>{
  loadError=(error as Error).message;process.parentPort?.postMessage({type:'load-error',message:loadError});if(latest)pending=latest;run();
});
