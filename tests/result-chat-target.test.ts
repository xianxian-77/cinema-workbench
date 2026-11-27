import test from 'node:test';
import assert from 'node:assert/strict';
import type {ProductionProject,ProductionTask} from '../src/shared/production-types';
import {citationRequest,projectOutputs} from '../src/renderer/assistant/result-target';
import {resultLocation} from '../src/renderer/assistant/result-location';
const project={id:'p',title:'雨夜来信',script:'下着雨。',assets:[{id:'asset',name:'街角',revisions:[{id:'v1',imagePath:'/first.png',number:1},{id:'v2',imagePath:'/new.png',number:2}]}],shots:[]} as unknown as ProductionProject;
test('结果定位保留提示词方案、白模任务、剧本与拆解的准确版本',()=>{
 assert.deepEqual(resultLocation({filesCount:0,target:{kind:'program',id:'program-v1',segmentId:'s1'}}),{stage:3,focus:{kind:'frame-prompt',id:'s1',programId:'program-v1'}});
 assert.deepEqual(resultLocation({filesCount:0,target:{kind:'previs',id:'model-v1',segmentId:'s1'}}),{stage:3,focus:{kind:'frame-prompt',id:'s1',taskId:'model-v1'}});
 assert.deepEqual(resultLocation({filesCount:0,target:{kind:'script',id:'script-v1'}}),{stage:0,focus:{kind:'script',id:'script-v1'}});
 assert.deepEqual(resultLocation({filesCount:0,target:{kind:'breakdown',id:'breakdown-v1'}}),{stage:0,focus:{kind:'breakdown',id:'breakdown-v1'}});
});
test('引用面板保留每个图像版本的身份，排除封存剧本与别的项目视频',()=>{
 const rows=projectOutputs(project,[{projectId:'other',kind:'video',filePath:'out.mp4',status:'completed'} as ProductionTask]);
 assert.deepEqual(rows.map(r=>r.key),['script:current','asset:asset:v2','asset:asset:v1']);
 assert.equal(rows.at(-1)?.reference?.revisionId,'v1');assert.equal(rows.at(-1)?.sourceFile,'/first.png');
 assert.deepEqual(projectOutputs({...project,archivedAt:'now'},[]),[]);
});
test('无需引用也能直接交谈；多件引用保持身份，顺序不决定修改对象',()=>{
 const rows=projectOutputs(project,[]); assert.equal(citationRequest('我想聊聊故事',[]),'我想聊聊故事');
 const text=citationRequest('不要雨夜，色彩参考这张图',[rows[0],rows[2]]);
 assert.match(text,/引用 1：剧本.*当前剧本/);assert.match(text,/引用 2：资产.*v1/);
});
test('stage outputs expose asset categories, narrative evidence, video prompts and exact model versions',()=>{
 const p={...project,assets:[...project.assets,{...project.assets[0],id:'mood',kind:'scene',purpose:'atmosphere'},{...project.assets[0],id:'prop',kind:'prop'}],shots:[{id:'s',order:1,title:'窗边',scriptSegment:'她推开窗。',action:'抬头',assetIds:[]}],frame:{...project.frame,programs:[{id:'p1',revision:2,segments:[{id:'seg',title:'开窗',prompt:'跟随人物',previs:{taskId:'model-adopted',revision:3,blendPath:'scene.blend',originalPrompt:'稳定机位'}}]}]}} as unknown as ProductionProject;
 const rows=projectOutputs(p,[],[{id:'model-new',projectId:'p',programId:'p1',segmentId:'seg',revision:4,status:'review',blendPath:'new.blend',prompt:'调整镜头'} as never]);
 assert.equal(rows.find(r=>r.key==='asset:mood:v1')?.assetKind,'氛围图');
 assert.equal(rows.find(r=>r.key==='asset:prop:v1')?.assetKind,'道具');
 assert.match(rows.find(r=>r.key==='shot:s')!.excerpt!,/她推开窗/);
 assert.equal(rows.find(r=>r.key==='plan:p1:seg')?.category,'视频提示词');
 assert.equal(rows.filter(r=>r.category==='白模').length,2);
 const text=citationRequest('修改这份白模',[rows.find(r=>r.key==='previs:model-new')!]);assert.match(text,/model-new.*p1.*seg/);assert.match(text,/调整镜头/);
 assert.equal(rows.filter(r=>r.category==='九宫格').length,0,'Do not mislabel asset workboards as per-scene storyboard output');
});
