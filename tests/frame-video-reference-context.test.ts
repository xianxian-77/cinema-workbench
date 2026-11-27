import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const load=()=>import(pathToFileURL(path.resolve('resources/frame/video-reference-context.mjs')).href);

test('video props retain appearance, dimensions and explicit exclusions without empty asset-board instructions',async()=>{
 const {projectVideoReference}=await load();
 const asset={id:'box',kind:'prop',name:'盒内蛋糕',description:'开盖纸盒，内有完整蛋糕与底托。',purpose:'prop'};
 const notes='糕体高150毫米、直径250毫米；保持开盖，不做空盒，不添加虫子、人手或剧情。';
 const before=JSON.stringify(asset),result=projectVideoReference(asset,notes,2);
 assert.match(result.adopt,/高150毫米、直径250毫米/);assert.match(result.adopt,/不做空盒/);assert.match(result.adopt,/完整蛋糕与底托/);assert.match(result.adopt,/不添加虫子、人手或剧情/);
 assert.equal(result.alias,'@图片3');assert.equal(JSON.stringify(asset),before);
});

test('hand references bind identity without requiring a carrying action, while actual video exclusions survive',async()=>{
 const {projectVideoReference,compactVideoReferenceBinding}=await load();
 const result=projectVideoReference({id:'hand',kind:'character',name:'未具名人物（仅手部）',description:'同一只人手托住盒底，向前搬盒。'},'从侧上方托住盒底并搬起。视频限制：不得出现人脸；不改变肤色。');
 assert.doesNotMatch(result.purpose+'\n'+result.adopt,/托住盒底|向前搬盒|并搬起/);assert.match(result.adopt,/不得出现人脸/);assert.match(result.purpose,/本段原稿决定/);
 const video=projectVideoReference({id:'scene',kind:'scene',name:'空房间',description:'绿色墙面。'},'视频排除项：无虫、无人手；本段不得新增角色。');
 assert.match(video.adopt,/无虫、无人手/);assert.match(video.adopt,/不得新增角色/);
 const bound=compactVideoReferenceBinding({subject:'空房间',purpose:'空间参考',adopt:'绿色墙面',exclude:'无虫、无人手'}, {kind:'scene'});
 assert.equal(bound.exclude,'无虫、无人手');
});

 test('projected appearance keeps long asset notes intact within the combined input budget',async()=>{
 const {projectVideoReference}=await load();
 const asset={id:'prop',kind:'prop',name:'杯子',description:'绿色陶瓷。'.repeat(300)};
 const notes='边缘保留可见细纹。'.repeat(300),reference=projectVideoReference(asset,notes);
 // Distinct notes must not be truncated to fit the old per-field limit.
 const distinct='细纹位置'+Array.from({length:900},(_,i)=>String(i)).join('、');
 const ref=projectVideoReference(asset,distinct);assert.ok(ref.adopt.includes(distinct));
 const director=await import(pathToFileURL(path.resolve('resources/frame/video-director.mjs')).href);
 assert.doesNotThrow(()=>director.videoDirectorInput({shot:{id:'one',title:'',description:'杯子静置桌面。',dialogue:[],sound:''},duration:6,model:'seedance2.5',visual_references:[ref]}));
 assert.ok(reference.adopt.includes('绿色陶瓷'));
});

test('known automatic reference purposes shorten without changing the image identity, adopted details or exclusions',async()=>{
 const {projectVideoReference,compactVideoReferenceBinding}=await load();
 const cases=[
  {kind:'reference',purpose:'atmosphere',name:'氛围图',short:'仅光影/色彩/情绪；身份依角色图'},
  {kind:'character',purpose:'identity',name:'同一人物的手部',short:'同一人手身份/可见结构；出场及动作依本段原稿'},
  {kind:'character',purpose:'identity',name:'红虫',short:'身份/可见身体结构；表演依本段原稿'},
  {kind:'scene',purpose:'scene',name:'厨房',short:'同一空间布局/材质/光线；全景先建边界，多角度核对同一布局，依剧情重设机位'},
  {kind:'prop',purpose:'prop',name:'蛋糕与纸盒',short:'同一道具外形/材质/尺度/组成；动作依本段原稿'},
  {kind:'reference',purpose:'reference',name:'其他参考',short:'图中可见特征；依本段剧情'},
 ];
 for(const [index,item] of cases.entries()){
  const reference=projectVideoReference({id:'asset-'+index,...item,description:'以可见图像维持同一外形。'},'尺寸及接触关系按本段原稿。',index);
  const binding={id:reference.id,alias:reference.alias,subject:reference.subject,purpose:reference.purpose,adopt:reference.adopt,exclude:reference.exclude};
  const before=structuredClone(binding),result=compactVideoReferenceBinding(binding,reference);
  assert.ok(item.short.length<binding.purpose.length,item.name);
  assert.equal(result.text,[binding.subject,item.short,binding.adopt].join('；'),item.name);
  assert.equal(result.exclude,binding.exclude);assert.deepEqual(binding,before);
  assert.equal(binding.id,'asset-'+index);assert.equal(binding.alias,'@图片'+(index+1));
 }
});

test('unknown and user-extended purposes plus all adopted features and exclusions remain verbatim',async()=>{
 const {projectVideoReference,compactVideoReferenceBinding}=await load();
 const automatic=projectVideoReference({id:'scene',kind:'scene',name:'厨房',description:'木桌与绿柜。'});
 for(const purpose of [
  automatic.purpose+'；本段必须先看清炉门。',
  automatic.purpose+'。',
  '九宫格仅供同一空间布局参考；每格不得变成成片；不能采用原视角。',
  '仅手部特写：本段必须明确托住盒底，不能穿过层架。',
 ]){
  const binding={id:'custom',alias:'@图片4',subject:'自定义场景/手部',purpose,
   adopt:'\n九宫格只作布局参考；糕体高至少150毫米、直径250毫米；虫体最高10毫米；红虫无肢，蛾子保留双翅。\n',
   exclude:'\n本段无人物、无剧情文字；不复制参考图九格、箭头、原构图与原视角。\n'};
  const before=structuredClone(binding),result=compactVideoReferenceBinding(binding,{kind:'scene'});
  assert.equal(result.text,[binding.subject,binding.purpose,binding.adopt].join('；'));
  assert.equal(result.exclude,binding.exclude);assert.deepEqual(binding,before);
 }
});
