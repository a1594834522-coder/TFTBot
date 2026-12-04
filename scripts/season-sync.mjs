#!/usr/bin/env node
/**
 * season-sync.mjs —— 把 data/ 整体切到 MetaTFT 当前赛季。同一时间只保留一个赛季。
 *
 *   node scripts/season-sync.mjs            # 赛季取 MetaTFT latest_cluster_id
 *   node scripts/season-sync.mjs --set 19
 *
 * 生成：tft-sets、metatft-zh-names、metatft-augment-names、metatft-augments.raw、
 * current-shop-mechanics、current-non-pool-units、battle-unit-policy、metatft-model/*，
 * 并把 comps.json 清成当前赛季的空表。阵容与前期棋盘随后用 `npm run metatft:sync` 拉取。
 *
 * 只取名称、费用、羁绊、牌池和图标；不引入技能数值。商店概率取 CommunityDragon
 * 游戏数据中当前赛季引用的 Shop 掉率表；当前赛季尚未出现时沿用最新一个赛季的表并在 source 注明。
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dataDir=path.join(root,'data');
const args=process.argv.slice(2);
const arg=k=>{const i=args.indexOf('--'+k);return i>=0?args[i+1]:undefined;};
const headers={Referer:'https://www.metatft.com/',Origin:'https://www.metatft.com','User-Agent':'Mozilla/5.0 (compatible; data-sync)'};
const sha=buf=>createHash('sha256').update(buf).digest('hex');
const log=(...a)=>console.log('[season]',...a);

async function download(url,extra={}){
  for(let attempt=0;;attempt++){
    try{
      const r=await fetch(url,{headers:{...headers,...extra}});
      if(!r.ok)throw Error(`${r.status} ${url}`);
      return {buf:Buffer.from(await r.arrayBuffer()),lastModified:r.headers.get('last-modified')};
    }catch(e){if(attempt>=2)throw e;await new Promise(r=>setTimeout(r,1500*(attempt+1)));}
  }
}
const parse=buf=>JSON.parse(buf.toString('utf8').replace(/^﻿/,''));
const getJson=async(url,extra)=>parse((await download(url,extra)).buf);
const write=(name,value,pretty=false)=>fs.writeFileSync(path.join(dataDir,name),JSON.stringify(value,null,pretty?2:0)+'\n');

const cluster=await getJson('https://api-hc.metatft.com/tft-comps-api/latest_cluster_id');
const set=Number(arg('set')??/^TFTSet(\d+)$/.exec(cluster.tft_set??'')?.[1]);
if(!Number.isInteger(set)||set<1)throw Error('无法确定当前赛季');
const tag=`TFTSet${set}`;
log(`切换到 S${set}`);

// —— 定义表与中文名 ——
const enUrl=`https://data.metatft.com/lookups/${tag}_latest_en_us.json`,zhUrl=`https://data.metatft.com/lookups/${tag}_latest_zh_cn.json`;
const [enFile,zhFile]=await Promise.all([download(enUrl),download(zhUrl)]);
const en=parse(enFile.buf),zh=parse(zhFile.buf);
if(en._metadata?.set!==tag||zh._metadata?.set!==tag)throw Error('定义表赛季不符');
const zhBy=list=>Object.fromEntries((list??[]).filter(e=>e.name).map(e=>[e.apiName,e.name]));
const enBy=list=>Object.fromEntries((list??[]).filter(e=>e.name).map(e=>[e.apiName,e.name]));
const zhUnits=zhBy(zh.units),zhTraits=zhBy(zh.traits),zhItems=zhBy([...zh.items,...(zh.armory_items??[])]),zhAugments=zhBy(zh.augments);
const enTraits=enBy(en.traits),enItems=enBy([...en.items,...(en.armory_items??[])]),enAugments=enBy(en.augments);
// MetaTFT 的中文表偶有缺项，回退英文名，不拿旧赛季名称凑。
const untranslated=[];
const pick=(zhMap,enMap,id)=>{if(zhMap[id])return zhMap[id];if(enMap[id]){untranslated.push(id);return enMap[id];}return '名称待更新';};

// —— 英雄与牌池 ——
const shop=en.units.filter(u=>u.shopUnit&&u.cost>0);
if(!shop.length)throw Error('定义表没有商店英雄');
const canonical=u=>u.apiName.startsWith('DA_')?u.apiName:u.assetNames?.[0]??u.apiName;
const shopIdOf=new Map(shop.map(u=>[u.apiName,canonical(u)]));
const aliases={};
const alias=(from,to)=>{if(from&&!aliases[from])aliases[from]=to;};
for(const u of shop){const id=canonical(u);alias(id,id);for(const x of [u.apiName,u.characterName,...(u.assetNames??[])])alias(x,id);}
for(const [asset,api]of Object.entries(en.unitAssetNames??{}))if(shopIdOf.has(api))alias(asset,shopIdOf.get(api));
// 变身形态（非商店单位，同名、同费且有羁绊）归入原英雄牌池，例如蜘蛛形态、猎豹形态。
const nonShop=en.units.filter(u=>!u.shopUnit);
for(const u of nonShop){
  if(!(u.cost>0)||!u.traitApiNames?.length)continue;
  const owners=shop.filter(s=>s.name===u.name&&s.cost===u.cost);
  if(owners.length!==1)continue;
  const id=canonical(owners[0]);
  for(const x of [u.apiName,...(u.assetNames??[])])alias(x,id);
  for(const [asset,api]of Object.entries(en.unitAssetNames??{}))if(api===u.apiName)alias(asset,id);
}
const nonPoolIds=[...new Set(nonShop.flatMap(u=>[u.apiName,...(u.assetNames??[])]).filter(id=>!aliases[id]))].sort();
const units=shop.map(u=>{
  const tier=u.shopTier||Math.min(u.cost,5);
  if(!u.poolCount)throw Error(`缺少牌池数量 ${u.apiName}`);
  return {id:canonical(u),cost:u.cost,tier,pool:u.poolCount};
}).sort((a,b)=>a.id.localeCompare(b.id));
for(const tier of new Set(units.map(u=>u.tier))){if(new Set(units.filter(u=>u.tier===tier).map(u=>u.pool)).size!==1)throw Error(`同档位牌池数量不一致：${tier}`);}

// —— 商店概率 ——
const map22Url='https://raw.communitydragon.org/latest/game/data/maps/shipping/map22/map22.bin.json';
log('下载 CommunityDragon 游戏数据（约 70MB）');
const map22=parse((await download(map22Url,{Referer:'',Origin:''})).buf);
const setEntries=Object.entries(map22).filter(([k,v])=>/\/Sets\/TFTSet\d+$/.test(k)&&v?.DropRateTables?.Shop);
const ownSet=setEntries.find(([,v])=>v.number===set);
const [setKey,setData]=ownSet??setEntries.sort((a,b)=>b[1].number-a[1].number)[0]??[];
const table=setData&&map22[setData.DropRateTables.Shop];
if(table?.__type!=='TftDropRateTable')throw Error('没找到商店掉率表');
const rows=table.mDropRatesByLevel.map(r=>Object.values(r).find(Array.isArray));
const oddsKeys=['OneCostOdds','TwoCostOdds','ThreeCostOdds','FourCostOdds','FiveCostOdds'];
const shopOdds=Object.fromEntries(oddsKeys.map((key,tier)=>{
  const points=[];let last;
  rows.forEach((row,i)=>{const p=Math.round((row[tier]??0)*1e4)/1e4;if(p!==last){points.push([i+1,p]);last=p;}});
  return [key,points];
}));
const oddsSource=ownSet?`CommunityDragon ${setKey} DropRateTables.Shop`:`CommunityDragon 尚无 ${tag}，沿用 ${setKey} 的 DropRateTables.Shop ${setData.DropRateTables.Shop}`;

// —— 目录 ——
const image=(kind,id)=>`https://cdn.metatft.com/file/metatft/${kind}/${id.toLowerCase()}.png`;
const stripTags=s=>String(s??'').replace(/<br\s*\/?>/gi,'\n').replace(/<[^>]+>/g,'').trim();
const zhUnitDefs=Object.fromEntries(zh.units.map(u=>[u.apiName,u]));
const characters=shop.map(u=>{
  const id=canonical(u),z=zhUnitDefs[u.apiName],s=u.stats??{};
  return {character_id:id,display_name:z?.name||u.name,trait_ids:u.traitApiNames??[],cost:u.cost,image_path:image('champions',id),
    ability:{name:z?.ability?.name||u.ability?.name,description:stripTags(z?.ability?.desc||u.ability?.desc),mana_cost:s.mana,mana_start:s.initialMana},
    stats:{armor:s.armor,health:s.hp,magic_resist:s.magicResist,attack_speed:s.attackSpeed,attack:s.damage,range:s.range}};
}).sort((a,b)=>a.cost-b.cost||a.character_id.localeCompare(b.character_id));
const itemDefs=[...en.items,...(en.armory_items??[])];
const catalog={
  characters:{[set]:characters},
  items:itemDefs.map(i=>({item_id:i.apiName,display_name:pick(zhItems,enItems,i.apiName),builds_from:i.composition??[],builds_into:itemDefs.filter(o=>o.composition?.includes(i.apiName)).map(o=>o.apiName),type:i.apiName.startsWith('DA_Component_')?1:i.composition?.length?2:3,image_path:image('items',i.apiName)})),
  traits:en.traits.map(t=>({trait_id:t.apiName,display_name:pick(zhTraits,enTraits,t.apiName),image_path:image('traits',t.apiName),type:t.type})),
  augments:en.augments.map(a=>({augment_id:a.apiName,display_name:pick(zhAugments,enAugments,a.apiName),tier:{Silver:1,Gold:2,Prismatic:3}[a.rarity]})),
};
const traitIds=new Set(catalog.traits.map(t=>t.trait_id));
for(const c of characters)c.trait_ids=c.trait_ids.filter(t=>traitIds.has(t));

// —— 名称表 ——
const unitNames={};
for(const u of en.units){const name=zhUnits[u.apiName]||u.name;if(!name)continue;for(const id of [u.apiName,...(u.assetNames??[])])unitNames[id]??=name;}
for(const [from,to]of Object.entries(aliases))unitNames[from]=characters.find(c=>c.character_id===to).display_name;
const nameMeta={set,locale:'zh_CN',source:zhUrl,fetchedAt:new Date().toISOString(),generated:zh._metadata.generated,release:zh._metadata.release,scope:'names-only',sha256:sha(zhFile.buf),untranslated:[...new Set(untranslated)].sort()};
const augmentName=Object.fromEntries(catalog.augments.map(a=>[a.augment_id,a.display_name]));
const names={meta:nameMeta,units:unitNames,
  traits:Object.fromEntries(catalog.traits.map(t=>[t.trait_id,t.display_name])),
  items:Object.fromEntries(catalog.items.map(i=>[i.item_id,i.display_name])),
  augments:augmentName};

// —— 海克斯评级 ——
const [patch,tiers]=await Promise.all([getJson('https://api-hc.metatft.com/tft-stat-api/patch'),getJson('https://api-hc.metatft.com/tft-stat-api/augments_tiers')]);
if(tiers.tft_set!==tag||tiers.tier_list_set!==tag)throw Error(`海克斯评级赛季不符：${tiers.tft_set}`);
const current=patch.current_patch??patch;
const augmentNames={meta:nameMeta,augments:Object.fromEntries(en.augments.map(a=>[a.apiName,{name:augmentName[a.apiName],rarity:a.rarity}]))};
for(const list of tiers.content?.content?.tierList??[])for(const e of list.content??[])if(e.type==='augment'&&!augmentNames.augments[e.id])augmentNames.augments[e.id]={name:'名称待更新'};

// —— 胜率模型 ——
const modelDir=path.join(dataDir,'metatft-model');
const modelFiles={
  'lookups.json':`https://data.metatft.com/model_lookupsEA_${tag}.json`,
  'model.json':`https://data.metatft.com/WinRateModelImproved_BoardStrengthEA_${tag}/model.json`,
  'group1-shard1of1.bin':`https://data.metatft.com/WinRateModelImproved_BoardStrengthEA_${tag}/group1-shard1of1.bin`,
};
const manifest={set,fetchedAt:new Date().toISOString(),files:{}},model={};
for(const [name,url]of Object.entries(modelFiles)){
  const {buf,lastModified}=await download(url);model[name]=buf;
  manifest.files[name]={url,bytes:buf.length,sha256:sha(buf),lastModified};
}
const modelJson=parse(model['model.json']);
const shards=modelJson.weightsManifest?.flatMap(m=>m.paths)??[];
if(shards.length!==1||shards[0]!=='group1-shard1of1.bin')throw Error('模型分片结构变化：'+shards.join(','));
const lookup=parse(model['lookups.json']);

// —— 战斗单位策略：羁绊不同的形态单独编码，未编码的非牌池单位从棋盘剔除 ——
const nonPoolText=JSON.stringify({set,source:`${enUrl}：shopUnit=false 且未归入商店英雄的单位`,ids:nonPoolIds},null,2)+'\n';
const traitKey=id=>id.replace(/^(?:DA_|TFT\d*_)/,'').replace(/[\d_]/g,'').toLowerCase();
const formName=(id,traits)=>{
  const found=traits.map(t=>catalog.traits.find(x=>traitKey(x.trait_id)===t.toLowerCase())??catalog.traits.find(x=>traitKey(x.trait_id).includes(t.toLowerCase()))).filter(Boolean);
  return found.length?found.map(t=>t.display_name).join(' / '):(unitNames[id]??'特殊形态');
};
const forms=Object.fromEntries(Object.entries(aliases).filter(([id,base])=>id!==base&&lookup.unit_encodings[id]!==undefined&&JSON.stringify(lookup.unit_traits[id])!==JSON.stringify(lookup.unit_traits[base])).map(([id,poolId])=>{
  const traits=[...new Set(lookup.unit_traits[id]??[])].filter(t=>!lookup.unit_traits[poolId]?.includes(t));
  return [id,{poolId,traits,name:formName(id,traits)}];
}));
const policy={set,evidence:{lookupSha256:manifest.files['lookups.json'].sha256,nonPoolSha256:sha(nonPoolText),seasonSha256:sha(enFile.buf),
  encoder:'live-board path: unencoded units skip embeddings; traits processed separately'},
  forms,excluded:nonPoolIds.filter(id=>lookup.unit_encodings[id]===undefined)};

// —— 写入 ——
fs.mkdirSync(modelDir,{recursive:true});
for(const [name,buf]of Object.entries(model))fs.writeFileSync(path.join(modelDir,name),buf);
fs.writeFileSync(path.join(modelDir,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
write('tft-sets.json',catalog);
write('metatft-zh-names.json',names,true);
write('metatft-augment-names.json',augmentNames,true);
write('metatft-augments.raw.json',{meta:{fetchedAt:new Date().toISOString(),source:'https://api-hc.metatft.com/tft-stat-api/augments_tiers',patch:`${current.patch}${current.b_patch_version??''}`},response:tiers});
write('current-shop-mechanics.json',{set,source:`MetaTFT ${tag} 定义表（${en._metadata.release}）；商店概率：${oddsSource}`,shopOdds,units,aliases},true);
fs.writeFileSync(path.join(dataDir,'current-non-pool-units.json'),nonPoolText);
write('battle-unit-policy.json',policy,true);
// 官网 / Blitz 阵容没有新赛季来源，清空后由 MetaTFT 阵容顶上。
write('comps.json',{sets:{[set]:[]}});
log(JSON.stringify({set,release:en._metadata.release,characters:characters.length,items:catalog.items.length,traits:catalog.traits.length,augments:catalog.augments.length,
  tiers:Object.fromEntries([...new Set(units.map(u=>u.tier))].map(t=>[t,units.filter(u=>u.tier===t).length])),aliases:Object.keys(aliases).length,nonPool:nonPoolIds.length,forms:Object.keys(forms).length,untranslated:nameMeta.untranslated}));
log('下一步：npm run build:core && npm run metatft:sync');
