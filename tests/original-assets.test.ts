import {afterEach,it,expect,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {crc32,deflateRawSync} from 'node:zlib';
import {ensureOriginalAsset,prepareOriginalAssets} from '../src/desktop/original-assets';

/** Minimal store/deflate zip writer for the provider archive fixture. */
function zip(files:Record<string,Buffer>){
  const locals:Buffer[]=[],central:Buffer[]=[];let offset=0;
  for(const [name,data] of Object.entries(files)){
    const nameBytes=Buffer.from(name),body=deflateRawSync(data),crc=crc32(data);
    const local=Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0x800,6);local.writeUInt16LE(8,8);
    local.writeUInt32LE(crc,14);local.writeUInt32LE(body.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(nameBytes.length,26);
    locals.push(local,nameBytes,body);
    const entry=Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50,0);entry.writeUInt16LE(20,4);entry.writeUInt16LE(20,6);entry.writeUInt16LE(0x800,8);entry.writeUInt16LE(8,10);
    entry.writeUInt32LE(crc,16);entry.writeUInt32LE(body.length,20);entry.writeUInt32LE(data.length,24);entry.writeUInt16LE(nameBytes.length,28);
    entry.writeUInt32LE(offset,42);
    central.push(entry,nameBytes);
    offset+=30+nameBytes.length+body.length;
  }
  const centralSize=central.reduce((total,bytes)=>total+bytes.length,0),count=Object.keys(files).length,end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(count,8);end.writeUInt16LE(count,10);end.writeUInt32LE(centralSize,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,...central,end]);
}
async function fixture(files:Record<string,Buffer>,manifestVersion?:string){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'tft-provider-'));
  const resources=path.join(root,'resources');
  await fs.mkdir(path.join(resources,'apps'),{recursive:true});
  await fs.writeFile(path.join(resources,'apps','amumu.bin'),zip(files));
  if(manifestVersion)await fs.writeFile(path.join(resources,'apps','manifest.json'),JSON.stringify([{uid:'amumu',version:manifestVersion}]));
  return {resources,cache:path.join(root,'cache')};
}
afterEach(()=>vi.unstubAllEnvs());

it('同版本原生 DLL 校验后复用，不重新写入已加载文件',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tft-provider-'));
  const file=path.join(dir,'fixture.dll'),bytes=Buffer.from('synthetic-test-asset');
  await ensureOriginalAsset(file,bytes);
  const write=vi.spyOn(fs,'writeFile');
  await ensureOriginalAsset(file,bytes);expect(write).not.toHaveBeenCalled();
  await expect(ensureOriginalAsset(file,Buffer.from('changed'))).rejects.toThrow('校验失败');
  write.mockRestore();
});

it('新版内核的 GEP 依赖 libowgameevents.dll 与旧版依赖一起解压到同目录',async()=>{
  const {resources,cache}=await fixture({
    'plugins/64/gep_tft.dll':Buffer.from('gep'),
    'plugins/64/gep_tftx64.dll':Buffer.from('gep-x64'),
    'plugins/64/libowgameevents.dll':Buffer.from('new-event-lib'),
    'plugins/64/libowgameevents64.dll':Buffer.from('old-event-lib'),
    'plugins/64/tft.node':Buffer.from('scoreboard-addon'),
    'plugins/64/future-dependency.dll':Buffer.from('future-lib'),
    'assets/unrelated.js':Buffer.from('ignore'),
  });
  const plugin=await prepareOriginalAssets(cache,resources),target=path.dirname(plugin);
  expect(path.basename(plugin)).toBe('gep_tft.dll');
  expect((await fs.readdir(target)).sort()).toEqual(['future-dependency.dll','gep_tft.dll','gep_tftx64.dll','libowgameevents.dll','libowgameevents64.dll','tft.node']);
  expect(await fs.readFile(path.join(target,'libowgameevents.dll'),'utf8')).toBe('new-event-lib');
  expect(await fs.readFile(path.join(target,'libowgameevents64.dll'),'utf8')).toBe('old-event-lib');
  expect(await fs.readFile(path.join(target,'future-dependency.dll'),'utf8')).toBe('future-lib');
});

it('插件包缺少事件库或全场记牌模块时拒绝启动原生采集',async()=>{
  const missingLibrary=await fixture({'plugins/64/gep_tft.dll':Buffer.from('gep'),'plugins/64/tft.node':Buffer.from('addon')});
  await expect(prepareOriginalAssets(missingLibrary.cache,missingLibrary.resources)).rejects.toThrow('libowgameevents');
  const missingAddon=await fixture({'plugins/64/gep_tft.dll':Buffer.from('gep'),'plugins/64/libowgameevents.dll':Buffer.from('lib')});
  await expect(prepareOriginalAssets(missingAddon.cache,missingAddon.resources)).rejects.toThrow('全场记牌模块');
});

it('优先使用 AppData 中比内置包更新的扩展包',async()=>{
  const {resources,cache}=await fixture({
    'plugins/64/gep_tft.dll':Buffer.from('bundled-gep'),
    'plugins/64/libowgameevents.dll':Buffer.from('bundled-lib'),
    'plugins/64/tft.node':Buffer.from('bundled-addon'),
  },'2.3.6');
  const appdata=await fs.mkdtemp(path.join(os.tmpdir(),'tft-appdata-'));
  const cacheRoot=path.join(appdata,'Amumu','CacheExtensions','amumu');
  for(const [name,addon] of [['2.4.3','new-addon'],['2.2.0','old-addon']] as const){
    await fs.mkdir(path.join(cacheRoot,name),{recursive:true});
    await fs.writeFile(path.join(cacheRoot,name,'amumu.bin'),zip({
      'plugins/64/gep_tft.dll':Buffer.from('cached-gep-'+name),
      'plugins/64/libowgameevents.dll':Buffer.from('cached-lib-'+name),
      'plugins/64/tft.node':Buffer.from(addon),
      'plugins/64/tft_pbe.node':Buffer.from(addon),
    }));
  }
  vi.stubEnv('APPDATA',appdata);
  const plugin=await prepareOriginalAssets(cache,resources),target=path.dirname(plugin);
  expect((await fs.readdir(target)).sort()).toEqual(['gep_tft.dll','libowgameevents.dll','tft.node','tft_pbe.node']);
  expect(await fs.readFile(path.join(target,'tft.node'),'utf8')).toBe('new-addon');
});

it('插件包未变化时直接复用已解压目录，不再读取和解压插件包；包更新后重新解压',async()=>{
  const files={'plugins/64/gep_tft.dll':Buffer.from('gep'),'plugins/64/libowgameevents.dll':Buffer.from('lib'),'plugins/64/tft.node':Buffer.from('addon')};
  const {resources,cache}=await fixture(files);
  const first=await prepareOriginalAssets(cache,resources);
  const archive=path.join(resources,'apps','amumu.bin'),read=fs.readFile;
  const spy=vi.spyOn(fs,'readFile').mockImplementation(((file:any,...rest:any[])=>file===archive?Promise.reject(new Error('archive should not be read')):(read as any)(file,...rest)) as any);
  try{expect(await prepareOriginalAssets(cache,resources)).toBe(first);}finally{spy.mockRestore();}
  await fs.writeFile(archive,zip({...files,'plugins/64/tft.node':Buffer.from('addon-v2')}));
  const second=await prepareOriginalAssets(cache,resources);
  expect(second).not.toBe(first);
  expect(await fs.readFile(path.join(path.dirname(second),'tft.node'),'utf8')).toBe('addon-v2');
});
