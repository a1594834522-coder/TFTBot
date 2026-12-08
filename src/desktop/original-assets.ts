import fs from 'node:fs/promises';
import path from 'node:path';
import { inflateRaw } from 'node:zlib';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
const inflate = promisify(inflateRaw);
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
/** Remembers which archive (path, size, mtime) was extracted into which directory, so a
 * normal start skips reading, hashing and inflating the tens-of-MB package. */
type IndexEntry = { size: number; mtimeMs: number; dir: string; files: Record<string, number> };
const indexFile = (cacheRoot: string) => path.join(cacheRoot, 'original-provider', 'index.json');
async function readIndex(cacheRoot: string): Promise<Record<string, IndexEntry>> {
  try { const value = JSON.parse(await fs.readFile(indexFile(cacheRoot), 'utf8')); return value && typeof value === 'object' ? value : {}; }
  catch { return {}; }
}
async function reuse(cacheRoot: string, source: string, entry: IndexEntry | undefined): Promise<string | null> {
  try {
    const stat = await fs.stat(source);
    if (!entry || entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs || !/^[0-9a-f]{16}$/.test(entry.dir)) return null;
    const target = path.join(cacheRoot, 'original-provider', entry.dir);
    const files = Object.entries(entry.files ?? {});
    if (!files.some(([name]) => name === 'gep_tft.dll')) return null;
    for (const [name, bytes] of files) {
      if (path.basename(name) !== name) return null;
      const file = await fs.stat(path.join(target, name));
      if (!file.isFile() || file.size !== bytes) return null;
    }
    return path.join(target, 'gep_tft.dll');
  } catch { return null; }
}
/** Extract unchanged provider files under the portable installation, so the game can read them. */
export async function prepareOriginalAssets(cacheRoot: string, resources: string): Promise<string> {
  let failure: unknown;
  const index = await readIndex(cacheRoot);
  for(const source of await originalArchives(resources)){
    const reused = await reuse(cacheRoot, source, index[source]);
    if (reused) { void cleanup(cacheRoot, path.dirname(reused)); return reused; }
    try{
      const stat=await fs.stat(source);
      const {plugin,files}=await extractOriginalAssets(cacheRoot,await fs.readFile(source));
      index[source]={size:stat.size,mtimeMs:stat.mtimeMs,dir:path.basename(path.dirname(plugin)),files};
      await fs.writeFile(indexFile(cacheRoot),JSON.stringify(index),'utf8').catch(()=>{});
      void cleanup(cacheRoot,path.dirname(plugin));
      return plugin;
    }catch(error){failure=error;}
  }
  throw failure instanceof Error?failure:new Error('原版插件包不可用');
}
/** Best effort: drop provider folders and per-game scoreboard files that are days old.
 * A folder still loaded by a running game is locked on Windows and simply stays. */
async function cleanup(cacheRoot: string, current: string) {
  const old = Date.now() - 3 * 24 * 60 * 60 * 1000;
  try {
    const providers = path.join(cacheRoot, 'original-provider');
    for (const name of await fs.readdir(providers)) {
      const dir = path.join(providers, name);
      if (dir === current || !/^[0-9a-f]{16}$/.test(name)) continue;
      try { if ((await fs.stat(dir)).mtimeMs < old) await fs.rm(dir, { recursive: true }); } catch { /* in use or already gone */ }
    }
  } catch { /* nothing cached yet */ }
  try {
    for (const name of await fs.readdir(cacheRoot)) {
      if (!/^scoreboard-(channel-\d+\.txt|calibration-\d+\.json)$/.test(name)) continue;
      const file = path.join(cacheRoot, name);
      try { if ((await fs.stat(file)).mtimeMs < old) await fs.unlink(file); } catch { /* in use or already gone */ }
    }
  } catch { /* cache root missing */ }
}
async function extractOriginalAssets(cacheRoot:string,archive:Buffer):Promise<{plugin:string;files:Record<string,number>}>{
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
      // Async inflate: this runs in the Electron main process.
      const data = method === 8 ? await inflate(compressed, { maxOutputLength: 10_000_000 }) : method === 0 ? compressed : null;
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
  return { plugin: path.join(target, 'gep_tft.dll'), files: Object.fromEntries([...selected].map(([name, bytes]) => [name, bytes.length])) };
}
