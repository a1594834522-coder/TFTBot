import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),runtime=path.dirname(require('electron'));
const pkg=JSON.parse(await fs.readFile('package.json','utf8'));
const stamp=new Date().toISOString().replace(/[-:.]/g,'');
// Fresh staging: never overwrite a running or previous release.
const output=path.resolve('desktop-release',`staging-${pkg.version}-${stamp}`,'TFTBot-win32-x64');
if(process.platform!=='win32'||process.arch!=='x64')throw Error('此打包入口针对 Windows x64');
for(const file of ['main.cjs','preload.cjs','battle-worker.cjs','native-reader-worker.cjs','scoreboard-worker.cjs','leaderboard-reader.ps1','renderer/index.html','metatft-model/model.json','metatft-model/manifest.json'])await fs.access(path.join('dist/desktop',file));
await fs.mkdir(output,{recursive:true});
await fs.cp(runtime,output,{recursive:true});
await fs.rename(path.join(output,'electron.exe'),path.join(output,'TFTBot.exe'));
const appRoot=path.join(output,'resources','app');await fs.mkdir(appRoot,{recursive:true});
// Source maps stay in dist for local debugging; they are not shipped.
await fs.cp('dist/desktop',appRoot,{recursive:true,filter:source=>!source.endsWith('.map')});
await fs.writeFile(path.join(appRoot,'package.json'),JSON.stringify({name:'tftbot-desktop',productName:'TFTBot',version:pkg.version,main:'main.cjs'},null,2));
const files={};
async function inventory(dir){for(const entry of await fs.readdir(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())await inventory(file);else files[path.relative(appRoot,file).replaceAll('\\','/')]=crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');}}
await inventory(appRoot);
await fs.writeFile(path.join(output,'BUILD-INFO.json'),JSON.stringify({version:pkg.version,builtAt:new Date().toISOString(),files},null,2));
const season=Math.max(...Object.keys(JSON.parse(await fs.readFile('data/tft-sets.json','utf8')).characters).map(Number));
await fs.writeFile(path.join(output,'使用说明.txt'),[
  `TFTBot ${pkg.version} · 云顶局内助手`,
  `保留整个文件夹，双击 TFTBot.exe 并确认 Windows 管理员授权。取消授权会退出。仅最新 S${season}，中文名称，MetaTFT 为主。`,
  '启动后进入系统托盘。对局开始后，透明浮窗自动显示。Ctrl+Alt+T 可展开记牌器、按费用查牌并置顶目标，Ctrl+Shift+F8 可显示或隐藏浮窗。',
  '原生采集仍需本机 E:\\amumu 组件。全场持牌需要建立索引，采集状态可在托盘图标查看。',
  '对手头像旁的百分比是对该玩家的单场预测。≈ 表示局面数据有缺项，— 表示当前无法估计。头像识别使用本机 Windows OCR。',
  '本地轮转日志保存在用户数据目录的 live-monitor 文件夹。',
  '在记牌器右键选目标，商店里会高亮对应的牌。按 Alt+R 启停自动 D。请使用默认刷新键 D 并关闭聊天输入框。命中即暂停，手动买完所有目标后继续。不会自动买牌。',
  '会持续花费金币，不保留余额。低于 2 金、切出游戏、隐藏浮窗、换回合、更改目标或商店无法确认时停止，需重新按快捷键启动。',
].join('\r\n')+'\r\n','utf8');
await fs.writeFile('dist/desktop-package.json',JSON.stringify({output,executable:path.join(output,'TFTBot.exe'),version:pkg.version},null,2));
console.log('[desktop staged] '+path.join(output,'TFTBot.exe'));
