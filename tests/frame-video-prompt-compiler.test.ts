import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {selectFrameReferences} from '../src/main/production/frame/video-reference-selection';
import {assertPromptFidelity} from '../src/main/production/prompt-compilation';
import {frameVideoSegmentPromptDuration} from '../src/shared/frame-video-prompt-document';
const load=()=>import(pathToFileURL(path.resolve('resources/frame/video-director.mjs')).href);
const cameraPhrase=(value:string)=>value.replace(/[。；;，,]+$/u,'');
test('legacy material bindings preserve compact timeline variants and upload their referenced images',()=>{
 for(const time of ['0-2s ', '0 秒 至 2.5 秒：', ' 0s ~ 2.5s ', '0～2s', '0　–　2　秒：']){
  const header = '【素材绑定】\r\n@图片1：灯。\r\n@图片2：门。\r\n';
  const shot = time+'机位：只见 @图片2；动作：她敲门。';
  const result = selectFrameReferences(header+shot,['lamp','door']);
  assert.deepEqual(result.referenceIds,['door']);
  assert.equal(result.prompt,'【素材绑定】\r\n@图片1：门。\r\n'+shot.replace('@图片2','@图片1'));
 }
 assert.throws(()=>selectFrameReferences('【素材绑定】\n@图片1：这张图形似 0～2s 的字样。',['lamp']),/缺少创作正文/);
});
function fixture(d:any,dialogue=false){
 const request=d.videoDirectorInput({shot:{id:'S01',title:'拿起杯子',description:'人物看杯子并伸手拿起。',dialogue:dialogue?[{speaker:'甲',text:'再试一次。'},{speaker:'甲',text:'再试一次。'}]:[],sound:''},duration:6,model:'seedance2.5',project_style:'项目画幅：9:16',visual_references:[{id:'a',alias:'@图片1',kind:'character',subject:'人物',purpose:'固定身份',adopt:'红色衣服',exclude:'不采用排版和文字'}]});
 const output={duration_sec:6,mode:'image2video',overview:'人物看杯子并伸手拿起。',global_settings:'16:9。红衣人物站在木桌旁，杯子位于人物右手前。',atmosphere:'左侧窗光形成柔和明暗，雨后空气安静，环境底声压低。',story_summary:{time:'午后',location:'木桌旁',characters:['红衣人物'],event:'人物观察杯子后伸手将它拿起。'},camera_system:'画幅2.39:1；真实摄影；自然窗光。',reference_bindings:[{id:'a',alias:'@图片1',subject:'人物',purpose:'固定身份',adopt:'红色衣服',exclude:'不采用排版和文字'}],timeline:Array.from({length:3},(_,i)=>({start_sec:i*2,end_sec:i*2+2,reference_aliases:['@图片1'],action:['人物眯眼看向杯沿，嘴角收紧。','右手从桌面上方靠近，手指接触杯柄。','人物握住杯柄，杯底抬离桌面。'][i],camera:{lens:'50毫米',aperture:'人物清晰，背景柔化',position:'人物右前方，镜头与眼睛等高',framing:'从人物半身移至手与杯子',support:'稳定器',movement:['从人物正面半身缓慢推近至胸部近景，随后停稳','镜头从左向右摇摄，从人物眼睛转向杯柄后停稳','以杯子为圆心向左环绕约四分之一圈，随后停稳'][i],focus:['人物眼睛清楚，杯子虚化。','焦点从眼睛移向指尖，背景保持虚化。','指尖和杯柄清楚，人物脸部虚化。'][i],stability:'稳定，无附加抖动'},dialogue:dialogue&&i<2?[{speaker:'甲',text:'再试一次。'}]:[],audio:'无对白；无音乐；杯子轻触桌面的声音',text_policy:'无字幕、无叠字'})),ending_state:'杯底离桌两厘米，手指仍抓住杯柄。',restrictions:['窗光从左侧照入。','本段不出现其他人物。'],assumptions:[]};
 return {request,output};
}
test('compiled prompts use one stage sentence and keep shot description, duration and content aligned',async()=>{
 const d=await load(),{request,output}=fixture(d),report=d.validateVideoDirectorOutput(output,request);
 assert.equal(report.valid,true,JSON.stringify(report.errors));const text=report.output.prompt;
 for(const shot of output.timeline){assert.ok(text.includes(shot.action));assert.ok(text.includes(shot.camera.movement));}
 const timedLines=text.split('\n').filter((line:string)=>/^镜头\d+｜/u.test(line));
 assert.equal(timedLines.length,output.timeline.length);
 assert.doesNotMatch(text,/【分场段落】|【镜头描述】|【时长】|【内容描述】|总时长：|画面呈现：|画面与表演：/);
 for(const [index,shot] of output.timeline.entries()){
  const line=timedLines[index];
  assert.match(line,new RegExp(`^镜头${index+1}｜[^｜]+｜${shot.end_sec-shot.start_sec}秒｜`,'u'));
  assert.ok(line.indexOf(shot.camera.position)>0&&line.indexOf(shot.camera.movement)>line.indexOf(shot.camera.position));
  assert.ok(line.includes(shot.action));
 }
 for(const field of ['position','focus'] as const)assert.ok(text.includes(cameraPhrase(output.timeline[0].camera[field])),field);
 assert.equal(report.output.ending_state,output.ending_state);
 assert.ok(!text.includes(output.ending_state));assert.doesNotMatch(text,/本段不出现其他人物|【限制】|【设计假设】/);assert.doesNotMatch(text,/16:9|2\.39:1/);
 assert.match(text,/^@图片1 [^\n]+排除范围：不采用排版和文字。/m);
 assert.equal(text.split('无字幕、无叠字').length-1,1);
 assert.doesNotMatch(text,/左侧窗光形成柔和明暗/);
 assert.doesNotMatch(text,/50毫米|稳定器|稳定，无附加抖动|人物清晰，背景柔化/);
 assert.equal((text.match(/无对白/g)||[]).length,1);assert.equal((text.match(/无音乐/g)||[]).length,1);
 assert.equal((text.match(/杯子轻触桌面的声音/g)||[]).length,3); // timed sound events are not deduplicated
 assert.doesNotMatch(text,/用途：.*采用：|不承诺硬锁首帧/);
 assert.deepEqual(selectFrameReferences(text,['a']).referenceIds,['a']);
});
test('each compiled segment starts with project and adopted breakdown style concept',async()=>{
 const d=await load(),{request,output}=fixture(d);
 request.project_style='风格参数：纸雕质感，低饱和暖色。\n项目画幅：9:16';
 request.production_context={adopted_visual_settings:{world_style:'世界观＋风格概念：微缩厨房如峡谷，虫子平视机位。'}};
 const report=d.validateVideoDirectorOutput(output,request);
 assert.equal(report.valid,true,JSON.stringify(report.errors));
 assert.equal(report.output.prompt.split('\n')[0],'风格＋概念：微缩厨房如峡谷，虫子平视机位。纸雕质感，低饱和暖色。');
 assert.equal(report.output.prompt_document.styleConcept,'微缩厨房如峡谷，虫子平视机位。纸雕质感，低饱和暖色。');
 const noStyle=d.validateVideoDirectorOutput(output,{...request,project_style:'项目画幅：9:16',production_context:{}});
 assert.equal(noStyle.valid,true,JSON.stringify(noStyle.errors));
 assert.equal(noStyle.output.prompt.startsWith('风格＋概念：'),false);
});
test('common visual perspective and continuity wording do not reject a valid segment',async()=>{
 const director=await load(),{request,output}=fixture(director);
 output.global_settings='全段沿用低机位微观视角，盆沿环绕一周；同一盏灯的光向跨镜头保持一致。';
 const report=director.validateVideoDirectorOutput(output,request);
 assert.equal(report.valid,true,JSON.stringify(report.errors));
 assert.equal(report.output.prompt_document.assetConsistency,output.global_settings);
 assert.ok(report.output.prompt_document.shots[0].camera.includes(output.timeline[0].camera.movement));
 output.global_settings+='采用首尾帧模式。';
 const invalid=director.validateVideoDirectorOutput(output,request);
 assert.equal(invalid.valid,false);
 assert.ok(invalid.errors.some((error:{code:string})=>error.code==='video_director.mode'));
});
test('accepted floating point drift is normalized before compiling prompt timing',async()=>{
 const director=await load(),{request,output}=fixture(director);
 output.timeline[2].start_sec=4.00005;
 output.timeline[2].end_sec=5.99995;
 const report=director.validateVideoDirectorOutput(output,request);
 assert.equal(report.valid,true,JSON.stringify(report.errors));
 assert.deepEqual(report.output.timeline.map((shot:{start_sec:number;end_sec:number})=>[shot.start_sec,shot.end_sec]),[[0,2],[2,4],[4,6]]);
 assert.equal(frameVideoSegmentPromptDuration({prompt:report.output.prompt,promptDocument:report.output.prompt_document}),request.duration);
 assert.equal(output.timeline[2].start_sec,4.00005);
 output.timeline[2].start_sec=4.01;
 assert.equal(director.validateVideoDirectorOutput(output,request).valid,false);
 const ends=[0,1.5,3.5,6];
 output.timeline.forEach((shot,index)=>{shot.start_sec=ends[index];shot.end_sec=ends[index+1];});
 const whole=director.validateVideoDirectorOutput(output,request);
 assert.equal(whole.valid,true,JSON.stringify(whole.errors));
 assert.deepEqual(whole.output.prompt_document.shots.map((shot:{duration:number})=>shot.duration),[1,2,3]);
 output.timeline=Array.from({length:7},(_,index)=>({...output.timeline[0],start_sec:index*6/7,end_sec:(index+1)*6/7}));
 assert.match(JSON.stringify(director.validateVideoDirectorOutput(output,request).errors),/镜头数量不能超过本段总秒数/);
});
test('blank optional video sections do not block a valid compiled prompt', async () => {
 const director = await load();
 const {request, output} = fixture(director);
 const blank = {
  ...output,
  atmosphere: ' ',
  camera_system: '',
  story_summary: {time: '', location: '木桌旁', characters: [], event: output.overview},
  timeline: output.timeline.map(shot => ({...shot, camera: {...shot.camera, lens: '', support: null}})),
 };
 const baseline = director.validateVideoDirectorOutput(output, request);
 const result = director.validateVideoDirectorOutput(blank, request);
 assert.equal(baseline.valid, true);
 assert.equal(result.valid, true, JSON.stringify(result.errors));
 assert.equal(result.output.prompt, baseline.output.prompt);
 assert.deepEqual(result.output.reference_bindings, output.reference_bindings);

 assert.equal(director.validateVideoDirectorOutput({
  ...blank,
  timeline: blank.timeline.map(shot => ({...shot, camera: {position: '贴地侧拍', movement: '固定'}})),
 }, request).valid, true);

 blank.timeline[0].camera.movement = '';
 const missingCamera = director.validateVideoDirectorOutput(blank, request);
 assert.equal(missingCamera.valid, false);
 assert.ok(missingCamera.errors.some((error: {path: string}) => error.path === '/timeline/0/camera'));
});

test('video outlines reuse actual reference roles when model observations omit them', async () => {
 const director = await load();
 const program = await import(pathToFileURL(path.resolve('resources/frame/video-program-director.mjs')).href);
 const {request: singleShot, output} = fixture(director);
 const reference = singleShot.visual_references[0];
 const request = director.videoDirectorInput({
  scope: 'script',
  source_script: {title: '拿起杯子', text: output.overview},
  model: singleShot.model,
  visual_references: [
   reference,
   {id: 'cup', alias: '@图片2', kind: 'prop', subject: '杯子', purpose: '道具外形', adopt: '陶瓷', exclude: '排版'},
  ],
 });
 const outline = {
  overview: output.overview,
  visual_bible: '红衣人物和木桌使用同一光源。',
  source_dialogue: [],
  assets: [{index: 1, description: '红衣人物', exclude: ''}, {index: 2, description: '陶瓷杯'}],
  segments: [{
   title: '拿起杯子', duration_sec: 6, reference_indices: [1],
   source_unit_ids: request.source_units.map((unit: {id: string}) => unit.id), brief: output.overview,
  }],
 };
 const planned = program.validateVideoProgramOutline(outline, request);
 assert.equal(planned.valid, true, JSON.stringify(planned.errors));
 const local = program.videoProgramSegmentRequest(request, planned.output, 0);
 assert.deepEqual(local.visual_references, [reference]);
 assert.equal(local.asset_observations[0].observation, '红衣人物');

 const segment = {
  ...output,
  timeline: output.timeline.map(shot => ({
   duration_sec: shot.end_sec - shot.start_sec, reference_indices: [1], action: shot.action,
   camera: shot.camera, dialogue_ids: [], audio: shot.audio, text_policy: shot.text_policy,
  })),
 };
 const compiled = program.validateVideoProgramSegment(segment, request, planned.output, 0);
 assert.equal(compiled.valid, true, JSON.stringify(compiled.errors));
 assert.deepEqual(compiled.output.reference_ids, [reference.id]);
 assert.deepEqual(compiled.output.output.reference_bindings, output.reference_bindings);
 assert.match(compiled.output.output.prompt, /^@图片1 固定人物的外形、结构与比例。/m);
 assert.match(compiled.output.output.prompt, /^@图片1 [^\n]*采用范围：红色衣服。/m);
 assert.doesNotMatch(compiled.output.output.prompt, /@图片2/);

 for (const assets of [[outline.assets[0], outline.assets[0]], [{...outline.assets[0], description: ' '}, outline.assets[1]]]) {
  const rejected = program.validateVideoProgramOutline({...outline, assets}, request);
  assert.equal(rejected.valid, false);
  assert.equal(rejected.errors[0].path, '/assets');
 }
});

test('video prompts separate concrete sound effects from original music direction',async()=>{
 const d=await load(),{request,output}=fixture(d),candidate=structuredClone(output);
 for(const shot of candidate.timeline)shot.audio='音效：杯底轻触木桌，衣袖擦过桌面；配乐：原创极简弦乐，72 BPM，克制渐强，在人物抬手时进入';
 const report=d.validateVideoDirectorOutput(candidate,request);
 assert.equal(report.valid,true,JSON.stringify(report.errors));
 assert.match(report.output.prompt,/音效：杯底轻触木桌/);
 assert.match(report.output.prompt,/配乐：原创极简弦乐，72 BPM/);
});
test('compaction preserves repeated authored speech and does not alter structured model output',async()=>{
 const d=await load(),{request,output}=fixture(d,true),before=JSON.stringify(output),report=d.validateVideoDirectorOutput(output,request);
 assert.equal(report.valid,true,JSON.stringify(report.errors));assert.equal(report.output.prompt.split('甲：「再试一次。」').length-1,2);assert.equal(JSON.stringify(output),before);
 assert.equal(report.output.overview,output.overview);assert.equal(report.output.timeline.length,3);
});


test('compact prompt keeps one stage sentence and never repeats the full narrative',async()=>{
 const d=await load(),{request,output}=fixture(d);
 output.overview='人物想拿杯子，却先被杯沿裂口吸引；他确认裂口后换握杯柄，抬起时留下短暂停顿，让观众看清这次选择。旧版本较长的说明仍应完整保留，不因新的短篇建议被静默截去。';
 output.story_summary.event=output.overview;
 output.global_settings='红衣人物站在木桌旁，杯子位于人物右手前。';
 const before=JSON.stringify(output),report=d.validateVideoDirectorOutput(output,request);
 assert.equal(report.valid,true,JSON.stringify(report.errors));const prompt=report.output.prompt;
 assert.match(prompt,/^分场｜拿起杯子\n分场描述：[^\n]+\n@图片1 /u);
 const stage=output.overview.split('。')[0]+'。';
 assert.equal(prompt.split(stage).length-1,1);
 assert.ok(!prompt.includes(output.overview));
 assert.doesNotMatch(prompt,/【基调与世界观】|【氛围】|【故事梗概】|【画面与描述】|【镜头与分镜提示词】|【锁定信息】/);
 assert.equal(JSON.stringify(output),before);assert.equal(report.output.overview,output.overview);
});

test('shot description keeps the complete viewing relationship while optional technical fields stay internal',async()=>{
 const d=await load(),{request,output}=fixture(d);
 output.timeline[0].camera.support='固定在杯子右侧的支架，相机与桌面保持接触。';
 output.timeline[2].camera.support=output.timeline[0].camera.support;
 output.timeline[0].camera.stability='静止支架，无人为抖动。';
 output.timeline[2].camera.stability=output.timeline[0].camera.stability;
 output.timeline[1].camera.support='手持相机，手肘抵住桌沿作为支点。';
 output.timeline[1].camera.stability='接触杯柄时轻晃一下，随后仍有细微手持呼吸晃动。';
 output.timeline[1].camera.position='贴近杯柄下沿，从指尖与杯柄之间的开放间隙取景。';
 output.timeline[1].camera.aperture='指尖和杯柄清楚，人物双眼虚化。';
 const report=d.validateVideoDirectorOutput(output,request);assert.equal(report.valid,true,JSON.stringify(report.errors));
 const description=report.output.prompt.split('\n').find((line:string)=>line.startsWith('镜头2｜'))!;
 for(const field of ['position','framing','movement','focus'] as const)assert.ok(description.includes(cameraPhrase(output.timeline[1].camera[field])),field);
 for(const field of ['lens','aperture','support','stability'] as const)assert.ok(!description.includes(output.timeline[1].camera[field]),field);
 assert.ok(description.includes(output.timeline[1].action));
 assert.deepEqual(report.output.timeline,output.timeline);
});
test('visible reactions remain the main prompt text without repeating static camera instructions',async()=>{
 const d=await load(),{request,output}=fixture(d);
 output.timeline[0].action='小虫原本贴着杯沿前行，听见杯内响动后触角猛地缩回，前足停在原处。';
 output.timeline[1].action='它先后退半步，再试探着伸出一只前足，另一只虫转头看向它。';
 output.timeline[2].action='两只虫同时停住，随后前一只慢慢靠近杯柄，身体仍压低。';
 const report=d.validateVideoDirectorOutput(output,request);
 assert.equal(report.valid,true,JSON.stringify(report.errors));
 const prompt=report.output.prompt;
 for(const shot of output.timeline)assert.ok(prompt.includes(shot.action));
 assert.equal((prompt.match(/^镜头\d+｜/gmu)||[]).length,3);
 assert.doesNotMatch(prompt,/画面呈现：|画面与表演：|运镜：/);
 assert.ok(prompt.includes(output.timeline[0].camera.position));
 assert.doesNotMatch(prompt,/焦距：|光圈：|支撑：|稳定性：/);
});
test('compact prompts need only the location, key camera action and performance for each time range',async()=>{
 const d=await load(),{request,output}=fixture(d);
 const timeline=output.timeline.map(({start_sec,end_sec,reference_aliases,dialogue,action},index)=>({start_sec,end_sec,reference_aliases,dialogue,action,
  location:index===2?'杯柄旁':'木桌旁',camera:{movement:['聚焦杯沿','摇向杯柄','手部特写'][index]}}));
 const report=d.validateVideoDirectorOutput({...output,global_settings:undefined,timeline},request);
 assert.equal(report.valid,true,JSON.stringify(report.errors));
 const lines=report.output.prompt.split('\n').filter((line:string)=>/^镜头\d+｜/u.test(line));
 assert.deepEqual(lines,[
  '镜头1｜聚焦杯沿，木桌旁｜2秒｜人物眯眼看向杯沿，嘴角收紧。',
  '镜头2｜摇向杯柄，木桌旁｜2秒｜右手从桌面上方靠近，手指接触杯柄。',
  '镜头3｜手部特写，杯柄旁｜2秒｜人物握住杯柄，杯底抬离桌面。',
 ]);
});
test('a six-second scene keeps five uneven shots and lists each image only in the prompt header',async()=>{
 const d=await load(),{request,output}=fixture(d);
 const prop={...request.visual_references[0],id:'cup',alias:'@图片2',kind:'prop',subject:'杯子'};
 const startTimes=[0,1,3,4,5,6];
 const actions=['人物走近。','人物抬手去够杯子。','水珠沿杯沿滑下。','人物盯住水珠。','人物扬起眉毛。'];
 const views=['对焦杯子','贴地迎拍','仰拍','俯拍','微距特写'];
 const timeline=actions.map((action,index)=>({start_sec:startTimes[index],end_sec:startTimes[index+1],location:'木桌旁',camera:{movement:views[index]},action,dialogue:[],reference_aliases:[index===2?'@图片2':'@图片1']}));
 const {kind: _kind,...binding}=prop;
 const report=d.validateVideoDirectorOutput({...output,mode:'multimodal2video',global_settings:undefined,reference_bindings:[...output.reference_bindings,binding],timeline},{...request,platform:{...request.platform,mode:'multimodal2video'},visual_references:[...request.visual_references,prop]});
 assert.equal(report.valid,true,JSON.stringify(report.errors));
 const lines=report.output.prompt.split('\n').filter((line:string)=>/^镜头\d+｜/u.test(line));
 assert.deepEqual(lines,actions.map((action,index)=>`镜头${index+1}｜${views[index]}，木桌旁｜${startTimes[index+1]-startTimes[index]}秒｜${action}`));
 assert.deepEqual(selectFrameReferences(report.output.prompt,['a','cup']).referenceIds,['a','cup']);
});
test('single-shot and whole-script director instructions both prioritize visible reactions',async()=>{
 const d=await load(),{request}=fixture(d),rootDir=path.resolve('resources/frame');
 const script=d.videoDirectorInput({scope:'script',source_script:{title:'拿起杯子',text:'人物看见裂口，停住后拿起杯子。'},model:'seedance2.5',visual_references:request.visual_references});
 for(const input of [request,script]){
  const guidance=await d.videoDirectorSystemPrompt(input,{rootDir});
  assert.match(guidance,/镜号｜镜头描述｜时长｜内容描述/);
  assert.match(guidance,/原对白逐字保留/);
  assert.match(guidance,/实际附件及稳定图号固定角色身份/);
 }
});

test('relative-scale validation keeps questionable ownership or values as nonblocking warnings',async()=>{
 const d=await load(),p=await import(pathToFileURL(path.resolve('resources/frame/video-program-director.mjs')).href),base=fixture(d);
 const request=d.videoDirectorInput({scope:'script',source_script:{title:'尺度测试',text:'角色甲靠近参照物。'},model:'seedance2.5',visual_references:base.request.visual_references,production_context:{target_duration_sec:6,scale_lock:'角色甲长1.2厘米，参照物长15厘米。',scale_anchors:[{name:'角色甲',quantity:1,lengthCm:1.2,widthCm:0.45,heightCm:0.45},{name:'参照物',quantity:1,lengthCm:15,widthCm:15,heightCm:12}],approved_shots:[]}});
 const part={id:'S01',title:'靠近',duration_sec:6,reference_ids:['a'],source_unit_ids:request.source_units.map((unit:any)=>unit.id),dialogue_ids:[],brief:'角色甲靠近参照物。'};
 const outline={segments:[part],visual_bible:'角色甲与参照物保持项目尺寸表比例。',assets:[],source_dialogue:[]};
 const accepted={...base.output,global_settings:'角色甲长1.2厘米，参照物长15厘米；两者在同一平面。',timeline:base.output.timeline.map(shot=>({duration_sec:2,reference_indices:[1],action:shot.action,camera:shot.camera,dialogue_ids:[],audio:shot.audio,text_policy:shot.text_policy}))};
 assert.equal(p.validateVideoProgramSegment(accepted,request,outline,0).valid,true);
 const rejected={...accepted,global_settings:'角色甲长1.2厘米，角色乙长20厘米。'};
 const report=p.validateVideoProgramSegment(rejected,request,outline,0);
 assert.equal(report.valid,true);
 assert.ok(report.warnings.some((message:string)=>message.includes('20厘米')));
 const wrongOwner={...accepted,global_settings:'角色甲长15厘米，参照物长15厘米。'};
 const wrongOwnerReport=p.validateVideoProgramSegment(wrongOwner,request,outline,0);
 assert.equal(wrongOwnerReport.valid,true);
 assert.ok(wrongOwnerReport.warnings.some((message:string)=>message.includes('角色甲')));
 const wrongAxis={...accepted,global_settings:'角色甲高1.2厘米，参照物长15厘米。'};
 const wrongAxisReport=p.validateVideoProgramSegment(wrongAxis,request,outline,0);
 assert.equal(wrongAxisReport.valid,true);
 assert.ok(wrongAxisReport.warnings.some((message:string)=>message.includes('高度')));
 const singleRequest={...base.request,production_context:request.production_context};
 assert.equal(d.validateVideoDirectorOutput({...base.output,global_settings:'角色甲长1.2厘米，参照物长15厘米。'},singleRequest).valid,true);
 const singleInvalid=d.validateVideoDirectorOutput({...base.output,global_settings:'角色乙长20厘米。'},singleRequest);
 assert.equal(singleInvalid.valid,true);
 assert.ok(singleInvalid.warnings.some((message:string)=>message.includes('20厘米')));
 const crossObject=d.validateVideoDirectorOutput({...base.output,global_settings:'角色甲长15厘米，参照物长15厘米。'},singleRequest);
 assert.equal(crossObject.valid,true);
 assert.ok(crossObject.warnings.some((message:string)=>message.includes('角色甲')));
 const grouped={...accepted,global_settings:'三种主体身长分别为3厘米、1.2厘米和2厘米；容器直径16厘米。',timeline:accepted.timeline.map(shot=>({...shot,dialogue:[]}))};
 const groupedRequest={...request,production_context:{...request.production_context,scale_anchors:[
  {name:'主体甲',quantity:1,lengthCm:3,widthCm:.6,heightCm:.6},
  {name:'主体乙',quantity:1,lengthCm:1.2,widthCm:.6,heightCm:.5},
  {name:'主体丙',quantity:1,lengthCm:2,widthCm:1,heightCm:.8},
  {name:'容器',quantity:1,lengthCm:20,widthCm:20,heightCm:12,diameterCm:16},
 ]}};
 assert.equal(p.validateVideoProgramSegment(grouped,groupedRequest,outline,0).valid,true);
 const unsupported={...grouped,global_settings:'三种主体身长分别为3厘米、1.2厘米和7厘米。'};
 const unsupportedReport=p.validateVideoProgramSegment(unsupported,groupedRequest,outline,0);
 assert.equal(unsupportedReport.valid,true);
 assert.ok(unsupportedReport.warnings.some((message:string)=>message.includes('7厘米')));
 const namedBoxes={...grouped,global_settings:'纸盒长20厘米、宽20厘米；蛋糕直径16厘米。'};
 assert.equal(p.validateVideoProgramSegment(namedBoxes,groupedRequest,outline,0).valid,true,'前一个对象的尺寸不能污染后面的纸盒尺寸');
});

test('compilation preserves real ratios, conditional constraints and each reference boundary',async()=>{
 const d=await load(),{request,output}=fixture(d);
 output.global_settings='项目画幅：16:9；糕体高度至少150毫米、直径约250毫米。纸盒位于人物右手前。';
 output.camera_system='画幅2.39:1；真实摄影。';
 output.restrictions=['道具侧面长宽比16:9，不能按输出竖屏比例拉伸。','除第二镜外，窗光从左侧照入。','必须保留盒内完整蛋糕和底托；不得复制参考图机位。'];
 output.reference_bindings[0].purpose='固定身份；保留接触杯子的手部结构';
 output.reference_bindings[0].adopt='红色衣服；身体高度不超过10毫米';
 output.reference_bindings[0].exclude='本段不得出现其他人物；不复制参考图的箭头、分格或原始视角';
 const report=d.validateVideoDirectorOutput(output,request);assert.equal(report.valid,true,JSON.stringify(report.errors));const prompt=report.output.prompt;
 assert.match(prompt,/糕体高度至少150毫米、直径约250毫米/);
 assert.match(prompt,/^@图片1 固定人物的外形、结构与比例。/m);
 assert.match(prompt,/^@图片1 [^\n]*采用范围：红色衣服；身体高度不超过10毫米。[^\n]*不复制参考图的箭头、分格或原始视角/m);
 assert.equal(prompt.split('身体高度不超过10毫米').length-1,1);
 assert.doesNotMatch(prompt,/保留接触杯子的手部结构|道具侧面长宽比|除第二镜外|不得复制参考图机位|【限制】/);
 assert.doesNotMatch(prompt,/9:16|画幅2\.39:1|项目画幅：16:9/);
 assert.deepEqual(report.output.reference_bindings,output.reference_bindings);
});

const budgetReview='镜头时长中有两镜超过2秒，与本段仅允许一镜超过2秒的预算冲突。';
test('candidate notes and whole-item legacy self-review stay outside provider instructions and technical scans',async()=>{
 const d=await load(),{request,output}=fixture(d);
 const notes=['待核对 @图片9、@音频1；未采用精确首帧模式。'];
 const candidate={...output,candidate_notes:notes,restrictions:[budgetReview,...output.restrictions],assumptions:['糕体高15厘米，三虫含触角最高不超过1厘米。','除第二镜外，从已存在的盒口观察；不为机位新增孔洞。']};
 const before=JSON.stringify(candidate),report=d.validateVideoDirectorOutput(candidate,request);
 assert.equal(report.valid,true,JSON.stringify(report.errors));assert.equal(JSON.stringify(candidate),before);
 assert.deepEqual(report.output.candidate_notes,[...notes,budgetReview]);
 for(const note of report.output.candidate_notes)assert.ok(!report.output.prompt.includes(note));
 assert.doesNotMatch(report.output.prompt,/糕体高15厘米|除第二镜外，从已存在的盒口观察|不为机位新增孔洞/);
 assert.deepEqual(report.output.reference_bindings,output.reference_bindings);
 assert.deepEqual(report.output.restrictions,output.restrictions);
});
test('legacy assumptions, mixed conditions and identical authored dialogue are never reclassified by keywords',async()=>{
 const d=await load(),{request,output}=fixture(d,true);
 for(const line of request.shot.dialogue)line.text=budgetReview;
 for(const shot of output.timeline)for(const line of shot.dialogue)line.text=budgetReview;
 const mixed=budgetReview+'但糕体高15厘米，门关后不透视门板。';
 const assumption='除第二镜外，窗光从左侧照入；参考图只定身份，不复制原机位。';
 const candidate={...output,restrictions:[mixed],assumptions:[assumption]};
 const report=d.validateVideoDirectorOutput(candidate,request);
 assert.equal(report.valid,true,JSON.stringify(report.errors));assert.equal(report.output.candidate_notes,undefined);
 assert.deepEqual(report.output.restrictions,[mixed]);assert.deepEqual(report.output.assumptions,[assumption]);
 assert.equal(report.output.prompt.split('甲：「'+budgetReview+'」').length-1,2);
 assert.doesNotMatch(report.output.prompt,/除第二镜外，窗光从左侧照入|参考图只定身份|门关后不透视门板/);
});
test('compilation and submission keep literal media tokens in quoted speech',async()=>{
 const director=await load(),planner=await import(pathToFileURL(path.resolve('resources/frame/video-program-director.mjs')).href);
 const base=fixture(director),speech='保留 @图片2 和 @图片99。';
 const refs=[base.request.visual_references[0],{...base.request.visual_references[0],id:'b',alias:'@图片2'}];
 const request=director.videoDirectorInput({scope:'script',source_script:{title:'读纸条',text:`甲说：「${speech}」`},model:'seedance2.5',visual_references:refs});
 const part={id:'S01',title:'读纸条',duration_sec:6,reference_ids:['a','b'],source_unit_ids:request.source_units.map((unit:any)=>unit.id),dialogue_ids:request.source_dialogue.map((line:any)=>line.id),brief:'甲读出纸条。'};
 assert.equal(part.dialogue_ids.length,1);
 const result=planner.validateVideoProgramSegment({overview:'甲读出纸条。',timeline:[{duration_sec:6,reference_indices:[2],camera:{movement:'固定'},action:'甲开口。',dialogue_ids:part.dialogue_ids}],restrictions:[],assumptions:[]},request,{segments:[part],visual_bible:'同一场景',assets:[]},0);
 assert.equal(result.valid,true,JSON.stringify(result.errors));
 const prompt=result.output.output.prompt;
 assert.deepEqual(result.output.reference_ids,['b']);
 assert.match(prompt,/原对白：甲：「保留 @图片2 和 @图片99。」/u);
 assert.deepEqual(selectFrameReferences(prompt,['b']),{prompt,referenceIds:['b']});
 assert.doesNotThrow(()=>assertPromptFidelity(prompt,prompt,1));
});

test('segment and legacy reconciliation exclude notes from scale checks, unused references and alias renumbering',async()=>{
 const d=await load(),p=await import(pathToFileURL(path.resolve('resources/frame/video-program-director.mjs')).href),base=fixture(d);
 const refs=[base.request.visual_references[0],{...base.request.visual_references[0],id:'b',alias:'@图片2'}];
 const request=d.videoDirectorInput({scope:'script',source_script:{title:'小虫',text:'小虫停在糕面。'},model:'seedance2.5',visual_references:refs});
 const part={id:'S01',title:'小虫停留',duration_sec:6,reference_ids:['a','b'],source_unit_ids:request.source_units.map((u:any)=>u.id),dialogue_ids:[],brief:'小虫停留。'};
 const outline={segments:[part],visual_bible:'虫体保持原尺度。',assets:[],source_dialogue:[]};
 const notes=['待核对 @图片1、@图片2、@图片9；虫高20厘米是未采用设想；精确首帧模式未使用。'];
 const raw={...base.output,candidate_notes:notes,timeline:base.output.timeline.map(shot=>({duration_sec:2,reference_indices:[2],action:shot.action,camera:shot.camera,dialogue_ids:[],audio:shot.audio,text_policy:shot.text_policy}))};
 const report=p.validateVideoProgramSegment(raw,request,outline,0);
 assert.equal(report.valid,true,JSON.stringify(report.errors));assert.deepEqual(report.output.reference_ids,['b']);
 assert.deepEqual(report.output.output.candidate_notes,notes);assert.equal(report.output.output.reference_bindings[0].alias,'@图片1');
 assert.doesNotMatch(report.output.output.prompt,/@图片2|@图片9|20厘米|精确首帧/);
 const legacy={scope:'script',overview:'小虫停留。',total_duration_sec:6,source_dialogue:[],segments:[{id:part.id,title:part.title,start_sec:0,end_sec:6,duration_sec:6,reference_ids:part.reference_ids,source_unit_ids:part.source_unit_ids,dialogue_ids:[],output:{...base.output,mode:'multimodal2video',candidate_notes:notes,reference_bindings:refs.map(({id,alias,subject,purpose,adopt,exclude})=>({id,alias,subject,purpose,adopt,exclude})),timeline:base.output.timeline.map(shot=>({...shot,reference_aliases:['@图片2']}))}}]};
 const reconciled=d.reconcileVideoDirectorOutput(legacy,request);
 assert.equal(reconciled.valid,true,JSON.stringify(reconciled.errors));assert.deepEqual(reconciled.output.segments[0].reference_ids,['b']);
 assert.deepEqual(reconciled.output.segments[0].output.candidate_notes,notes);
});
