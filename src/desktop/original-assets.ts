import fs from 'node:fs/promises';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
/** Loaded DLLs cannot be overwritten on Windows; immutable versioned assets must be reused. */
export async function ensureOriginalAsset(file: string, bytes: Buffer) {
  try {
    const existing = await fs.readFile(file);
    if (!existing.equals(bytes)) throw new Error('原版插件缓存校验失败，请保留现场后检查文件');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await fs.writeFile(file, bytes, {flag:'wx'});
  }
}
/** Reuse the whole injected-plugin directory instead of a fixed file list: Amumu
 * has already renamed the GEP event library twice (libowgameevents64.dll ->
 * libowgameevents.dll), and a future kernel may add another dependency. */
const PROVIDER_DIR = 'plugins/64/';
const version=(value:string)=>/^(\d+)\.(\d+)\.(\d+)/.exec(value)?.slice(1).map(Number)??[0,0,0];
const compare=(a:number[],b:number[])=>{for(let i=0;i<3;i++){const d=(a[i]??0)-(b[i]??0);if(d)return d;}return 0;};
/** The installed shell refreshes the extension under AppData before the bundled copy;
 * Amumu 0.2.19 shipped 2.3.6 while the working S19 kernel was the 2.4.3 cache. */
async function originalArchives(resources:string){
  const bundled=path.join(resources,'apps','amumu.bin');
  const archives=[bundled];
  let bundledVersion:number[]|null=null;
  try{
    const manifest=JSON.parse(await fs.readFile(path.join(resources,'apps','manifest.json'),'utf8'));
    const entry=Array.isArray(manifest)?manifest.find(item=>item?.uid==='amumu'):null;
    if(entry)bundledVersion=version(String(entry.version));
  }catch{}
  if(!bundledVersion||!process.env.APPDATA)return archives;
  const root=path.join(process.env.APPDATA,'Amumu','CacheExtensions','amumu');
  const cached:Array<{file:string;version:number[]}>=[];
  try{
    for(const name of await fs.readdir(root)){
      const candidate=path.join(root,name,'amumu.bin');
      if(compare(version(name),bundledVersion)<=0)continue;
      try{await fs.access(candidate);}catch{continue;}
      cached.push({file:candidate,version:version(name)});
    }
  }catch{}
  cached.sort((a,b)=>compare(b.version,a.version));
  return [...cached.map(item=>item.file),...archives];
}
/** Extract unchanged provider files under the portable installation, so the game can read them. */
export async function prepareOriginalAssets(cacheRoot: string, resources: string): Promise<string> {
  let failure: unknown;
  for(const source of await originalArchives(resources)){
    try{return await extractOriginalAssets(cacheRoot,await fs.readFile(source));}catch(error){failure=error;}
  }
  throw failure instanceof Error?failure:new Error('原版插件包不可用');
}
async function extractOriginalAssets(cacheRoot:string,archive:Buffer):Promise<string>{
  let end = archive.length - 22;
  for (; end >= Math.max(0, archive.length - 65557); end--) if (archive.readUInt32LE(end) === 0x06054b50) break;
  if (end < 0 || archive.readUInt32LE(end) !== 0x06054b50) throw new Error('原版插件包格式无效');
  let position = archive.readUInt32LE(end + 16);
  const selected = new Map<string, Buffer>();
  for (let n = 0; n < archive.readUInt16LE(end + 10); n++) {
    if (archive.readUInt32LE(position) !== 0x02014b50) throw new Error('原版插件目录损坏');
    const length = archive.readUInt16LE(position + 28);
    const name = archive.subarray(position + 46, position + 46 + length).toString('utf8');
    if (name.startsWith(PROVIDER_DIR) && !name.endsWith('/')) {
      const file = path.basename(name);
      if (!file || file === '.' || file === '..') throw new Error('原版插件文件名无效');
      const offset = archive.readUInt32LE(position + 42), size = archive.readUInt32LE(position + 20), expanded = archive.readUInt32LE(position + 24);
      if (expanded > 10_000_000 || archive.readUInt32LE(offset) !== 0x04034b50) throw new Error('原版插件长度无效');
      const start = offset + 30 + archive.readUInt16LE(offset + 26) + archive.readUInt16LE(offset + 28);
      if (start + size > archive.length) throw new Error('原版插件已截断');
      const compressed = archive.subarray(start, start + size), method = archive.readUInt16LE(position + 10);
      const data = method === 8 ? inflateRawSync(compressed, { maxOutputLength: 10_000_000 }) : method === 0 ? compressed : null;
      if (!data || data.length !== expanded) throw new Error('原版插件解压校验失败');
      selected.set(file, data);
    }
    position += 46 + length + archive.readUInt16LE(position + 30) + archive.readUInt16LE(position + 32);
  }
  if (!selected.has('gep_tft.dll') || !selected.has('tft.node')) throw new Error('缺少最新赛季 GEP 或全场记牌模块');
  // Amumu 2.3.6+ renamed the injected GEP dependency to libowgameevents.dll;
  // older kernels still need libowgameevents64.dll. Without either, GEP fails
  // with LoadLibrary error 126 and no native frame ever arrives.
  if (!selected.has('libowgameevents.dll') && !selected.has('libowgameevents64.dll')) throw new Error('原版插件包缺少 GEP 事件库（libowgameevents）');
  const target = path.join(cacheRoot, 'original-provider', createHash('sha256').update(archive).digest('hex').slice(0, 16));
  await fs.mkdir(target, { recursive: true });
  for (const [name, bytes] of selected) await ensureOriginalAsset(path.join(target, name), bytes);
  return path.join(target, 'gep_tft.dll');
}
