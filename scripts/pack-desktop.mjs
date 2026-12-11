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
async function inventory(root,dir=root,files={}){for(const entry of await fs.readdir(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())await inventory(root,file,files);else files[path.relative(root,file).replaceAll('\\','/')]=crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');}return files;}
const files=await inventory(appRoot);
// Optional Amumu kernel (an Amumu `resources` layout: win64/ + apps/amumu.bin), shipped as resources/amumu
// so the app works without a separate Amumu install. See scripts/make-amumu-bundle.ps1.
const amumuSource=process.env.TFTBOT_AMUMU_BUNDLE?.trim();
let amumu=null;
if(amumuSource){
  for(const file of ['win64/node-native.node','win64/amumu.exe','win64/overlay_x64.dll','win64/overlay-helper_x64.exe','apps/amumu.bin'])
    await fs.access(path.join(amumuSource,file)).catch(()=>{throw Error(`Amumu 内核缺少 ${file}（${amumuSource}）`);});
  const target=path.join(output,'resources','amumu');
  await fs.cp(path.join(amumuSource,'win64'),path.join(target,'win64'),{recursive:true});
  await fs.mkdir(path.join(target,'apps'),{recursive:true});
  await fs.copyFile(path.join(amumuSource,'apps','amumu.bin'),path.join(target,'apps','amumu.bin'));
  await fs.copyFile(path.join(amumuSource,'apps','manifest.json'),path.join(target,'apps','manifest.json')).catch(()=>{});
  amumu={files:await inventory(target)};
  console.log(`[desktop staged] Amumu 内核 ${Object.keys(amumu.files).length} 个文件，amumu.bin ${amumu.files['apps/amumu.bin']}`);
}else if(process.env.TFTBOT_REQUIRE_AMUMU==='1')throw Error('TFTBOT_REQUIRE_AMUMU=1 但没有提供 TFTBOT_AMUMU_BUNDLE');
else console.warn('[desktop staged] 未提供 TFTBOT_AMUMU_BUNDLE，安装包不含 Amumu 内核');
await fs.writeFile(path.join(output,'BUILD-INFO.json'),JSON.stringify({version:pkg.version,builtAt:new Date().toISOString(),files,amumu},null,2));
const season=Math.max(...Object.keys(JSON.parse(await fs.readFile('data/tft-sets.json','utf8')).characters).map(Number));
await fs.writeFile(path.join(output,'使用说明.txt'),[
  `TFTBot ${pkg.version} · 云顶局内助手`,
  `解压后双击 TFTBot.exe；请保留整个文件夹，不要只拷贝 exe。仅最新 S${season}，中文名称，MetaTFT 为主。`,
  '首次运行如果出现“Windows 已保护你的电脑”，点“更多信息”→“仍要运行”（程序暂未做代码签名）。',
  ...(amumu?['已内置 Amumu 采集内核，无需另外安装 Amumu。']:['前置条件：本机需要先安装 Amumu。TFTBot 会自动查找 Amumu 安装目录；找不到时会弹窗让你选择，之后也可以在托盘菜单“选择 Amumu 目录…”中修改。']),
  '启动后进入系统托盘。对局开始后，透明浮窗自动显示。Ctrl+Alt+T 可展开记牌器、按费用查牌并置顶目标，Ctrl+Shift+F8 可显示或隐藏浮窗。',
  '全场持牌需要建立索引，采集状态可把鼠标停在托盘图标上查看。',
  '对手头像旁的百分比是对该玩家的单场预测。≈ 表示局面数据有缺项，— 表示当前无法估计。头像识别使用本机 Windows OCR，需要系统装有中文（或玩家昵称所用语言）的 OCR 语言包。',
  '本地轮转日志保存在用户数据目录的 live-monitor 文件夹。',
  '工程测试通过，真实排位收益待校准。当前不执行自动买牌、刷新、摆位或其它游戏输入。',
].join('\r\n')+'\r\n','utf8');
await fs.writeFile('dist/desktop-package.json',JSON.stringify({output,executable:path.join(output,'TFTBot.exe'),version:pkg.version,amumu:!!amumu},null,2));
console.log('[desktop staged] '+path.join(output,'TFTBot.exe'));
