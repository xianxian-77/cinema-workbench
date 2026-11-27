import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { frameProductionContext } from '../src/main/production/frame/production-context';
import { frameSourceUnits } from '../src/shared/frame-source';
import type { ProductionProject } from '../src/shared/production-types';
const load = (file: string) => import(pathToFileURL(path.resolve('resources/frame', file)).href);
test('a valid five-scene allocation keeps its source links and structured prompt, even for overlapping shot sources', async () => {
    const director = await load('video-director.mjs'), planner = await load('video-program-director.mjs');
    const actions = ['米粒停在盘边。', '米粒滚向低处。', '水珠把米粒推离盘面。', '海绵接住米粒。', '水滴悬在海绵边缘。'];
    const durations = [5, 8, 12, 18, 7];
    const titles = ['盘缘：等待', '盘缘：滚动', '盘缘：离地', '水槽：接住', '水槽：悬滴'];
    const script = actions.join('');
    const request = director.videoDirectorInput({ scope: 'script', source_script: { title: '接住米粒', text: script }, model: 'seedance2.5', project_style:'纸雕质感。\n项目画幅：16:9', production_context: {
        target_duration_sec: 50,
        adopted_visual_settings:{world_style:'台面是微缩地形。'},
        approved_shots: actions.map((action, index) => ({id: `shot-${index}`, source_text: script, action, duration_sec: durations[index], duration_locked: true, duration_lock: 'exact'})),
        narrative_scenes: titles.map((heading, index) => ({heading, current_duration_sec: durations[index], shot_ids: [`shot-${index}`]})),
    }, visual_references: [{id: 'reference', alias: '@图片1', kind: 'reference', subject: '盘和水槽', purpose: '空间', adopt: '固定空间', exclude: '图中文字'}] });
    const draft = {overview: '依次经过盘缘和水槽', visual_bible: '保持同一空间和米粒', source_dialogue: [], assets: [{index: 1, description: '盘和水槽'}],
        segments: request.source_units.map((unit: {id: string; text: string}, index: number) => ({title: titles[index], duration_sec: durations[index], approved_shot_indices: [index+1], reference_indices: [1], source_unit_ids: [unit.id], brief: unit.text}))};
    const [first, second, ...remaining] = draft.segments;
    const merged = {...first, title:titles[0], approved_shot_indices:[1,2], source_ranges:[{unit_id:'unknown',text:'无效坐标'}], source_unit_ids: [...first.source_unit_ids, ...second.source_unit_ids]};
    const recovered=planner.validateVideoProgramOutline({...draft, segments: [merged, ...remaining]}, request);
    assert.equal(recovered.valid,false);
    assert.ok(recovered.errors.some((error:{path:string})=>error.path.includes('source_ranges')));
    const result = planner.validateVideoProgramOutline(draft, request);
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    assert.deepEqual(result.output.segments.map((part: {title: string}) => part.title), titles);
    assert.deepEqual(result.output.segments.map((part: {duration_sec: number}) => part.duration_sec), durations);
    const reordered = planner.validateVideoProgramOutline({...draft,segments:draft.segments.map((part:any,index:number)=>({...part,title:titles[index]})).reverse()},request);
    assert.equal(reordered.valid,false);
    const authored = [];
    for (const [index, action] of actions.entries()) {
        const local = planner.videoProgramSegmentRequest(request, result.output, index);
        assert.deepEqual(local.production_context.approved_shots.map((shot: {id: string; action: string}) => [shot.id, shot.action]), [[`shot-${index}`, action]]);
        assert.deepEqual(local.production_context.source_context_shots, []);
        const segment = planner.validateVideoProgramSegment({overview: action, global_settings: '盘缘环绕一周，盘缘与水槽的位置关系跨镜头保持一致。', camera_system: '低位固定观察', timeline: [{duration_sec: durations[index], reference_indices: [1], action, camera: {position: '贴近支撑面', framing: '米粒与支撑面同时入画', movement: '固定机位', focus: '米粒和接触点'}, dialogue_ids: [], audio: '厨房底声', text_policy: '无字幕'}], ending_state: action, restrictions: [], assumptions: []}, request, result.output, index);
        assert.equal(segment.valid, true, JSON.stringify(segment.errors));
        authored.push(segment.output);
    }
    const program = planner.assembleProgram(result.output, authored, request);
    assert.equal(program.valid, true, JSON.stringify(program.errors));
    assert.deepEqual(program.output.segments.map((part: {source_shot_ids: string[]}) => part.source_shot_ids), actions.map((_, index) => [`shot-${index}`]));
    const numbers=['一','二','三','四','五'];
    for(const [index,segment] of program.output.segments.entries()){
        const [style,heading,summary]=segment.output.prompt.split('\n');
        assert.equal(style,'风格＋概念：台面是微缩地形。纸雕质感。');
        assert.equal(segment.output.prompt_document.styleConcept,'台面是微缩地形。纸雕质感。');
        assert.equal(heading,`分场${numbers[index]}｜${titles[index]}`);
        assert.equal(summary,`分场描述：${actions[index]}`);
        assert.equal(segment.output.prompt_document.assetConsistency,'盘缘环绕一周，盘缘与水槽的位置关系跨镜头保持一致。');
        assert.match(segment.output.prompt,new RegExp(`^镜头${index+1}｜[^｜]+｜${durations[index]}秒｜`,'mu'));
    }
});

test('short and long scenes keep their order and overlapping sources speak only once', async () => {
    const director=await load('video-director.mjs'), planner=await load('video-program-director.mjs');
    const first='甲说：“先等一等。”',second='乙沿着走廊走到窗边。';
    const request=director.videoDirectorInput({scope:'script',source_script:{title:'门口',text:`${first}\n${second}`},model:'seedance2.0_vip',
        production_context:{target_duration_sec:21,approved_shots:[{id:'a',source_text:first,action:'甲让乙等待。',duration_sec:2},{id:'b',source_text:`${first}\n${second}`,action:second,duration_sec:19}],
            narrative_scenes:[{heading:'门口',shot_ids:['a'],current_duration_sec:2},{heading:'走廊',shot_ids:['b'],current_duration_sec:19}]},
        visual_references:[{id:'ref',alias:'@图片1',kind:'character',subject:'甲',purpose:'身份',adopt:'身份',exclude:'文字'}]});
    const result=planner.validateVideoProgramOutline({overview:'从门口走向窗边',visual_bible:'保持门口和走廊的空间关系',assets:[{index:1,description:'甲'}],source_dialogue:request.source_dialogue,
        segments:[
            {title:'门口',duration_sec:4,approved_shot_indices:[1],reference_indices:[1],brief:'甲叫住乙。',source_unit_ids:[request.source_units[0].id]},
            {title:'走廊起步',duration_sec:8,approved_shot_indices:[2],reference_indices:[1],brief:'乙沿走廊前行。',source_ranges:[{unit_id:request.source_units[1].id,text:'乙沿着走廊'}]},
            {title:'走廊停步',duration_sec:9,approved_shot_indices:[2],reference_indices:[1],brief:'乙在窗边停步。',source_ranges:[{unit_id:request.source_units[1].id,text:'走到窗边。'}]},
        ]},request);
    assert.equal(result.valid,true,JSON.stringify(result.errors));
    assert.deepEqual(result.output.segments.map((part:any)=>[part.title,part.duration_sec,part.approved_shot_indices]),[['门口',4,[1]],['走廊起步',8,[2]],['走廊停步',9,[2]]]);
    assert.deepEqual(result.output.source_dialogue,request.source_dialogue);
    assert.deepEqual(result.output.segments.map((part:any)=>part.dialogue_ids.length),[1,0,0]);
    const authored:Record<string,unknown>[]=[];
    for(const [index,part] of result.output.segments.entries()){
        const action=['甲让乙停在门口。','乙沿走廊向前走。','乙走到窗边停下。'][index];
        const segment=planner.validateVideoProgramSegment({overview:action,timeline:[{duration_sec:part.duration_sec,reference_indices:[1],location:part.scene_index===1?'门口':'走廊',camera:{movement:'固定'},action,dialogue_ids:part.dialogue_ids}],restrictions:[],assumptions:[]},request,result.output,index,authored);
        assert.equal(segment.valid,true,JSON.stringify(segment.errors));
        authored.push(segment.output);
    }
    const program=planner.assembleProgram(result.output,authored,request);
    assert.equal(program.valid,true,JSON.stringify(program.errors));
    assert.deepEqual(program.output.segments.map((part:any)=>part.output.prompt.split('\n')[0]),['分场一｜门口','分场二｜走廊','分场二｜走廊']);
    assert.deepEqual(program.output.segments.map((part:any)=>part.output.prompt.match(/^镜头\d+/mu)?.[0]),['镜头1','镜头2','镜头3']);
    assert.equal(program.output.segments.map((part:any)=>part.output.prompt).join('\n').split('先等一等。').length-1,1);
});

function longNarrativeProject(): ProductionProject {
    const script = Array.from({ length: 240 }, (_, index) => `人物在原路径完成第${index + 1}项动作，然后停下观察。`).join('\n');
    const units = frameSourceUnits(script);
    const output = { scenes: [0, 1].map(index => ({ id: `SC${index + 1}`, heading: `路径${index + 1}`, source_ids: units.slice(index * 120, (index + 1) * 120).map(unit => unit.id) })), shots: units.map((unit, index) => ({ id: `SH${index + 1}`, scene_id: index < 120 ? 'SC1' : 'SC2', source_ids: [unit.id], stage: 2 })) };
    return { id: 'long-narrative', title: '长篇路径', script, assets: [], aspectRatio: '16:9', shots: units.map((unit, index) => ({ id: `shot-${index}`, order: index, sourceBreakdownShotId: `SH${index + 1}`, scriptSegment: unit.text, duration: 15, action: unit.text, prompt: unit.text, assetIds: [] })), frame: { version: 1, programs: [], selectedBreakdownId: 'breakdown', breakdownCandidates: [{ id: 'breakdown', sourceText: script, settings: { sceneStructure: 'flexible', count: 1, targetDurationSec: 3600, density: 'balanced', pacing: { stage_weights: [0, 100] } }, output }] } } as unknown as ProductionProject;
}

test('two shots citing the same paragraph each keep their own spoken line after the scene splits', async () => {
    const planner = await load('video-program-director.mjs');
    const text = '甲说：“进来。”乙走进门，说：“我来了。”';
    const lines = [
        {id:'D1',unit_id:'U1',speaker:'甲',text:'进来。',occurrence:0},
        {id:'D2',unit_id:'U1',speaker:'乙',text:'我来了。',occurrence:0},
    ];
    const request = {source_units:[{id:'U1',text}],production_context:{
        approved_shots:lines.map(line => ({dialogue:line.speaker+'：'+line.text})),
    }};
    const parts = lines.map((_,i) => ({
        adopted_scene_slot:true, approved_shot_indices:[i+1], source_unit_ids:['U1'],
    }));
    const result = planner.applyVideoProgramDialogueCatalog({segments:parts}, lines, request);
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    assert.deepEqual(result.output.segments.map((part: {dialogue_ids:string[]}) => part.dialogue_ids), [['D1'],['D2']]);
});
test('166 seconds of adopted scenes retain their own lengths and dialogue across five rhythm stages', async () => {
    const director = await load('video-director.mjs'), planner = await load('video-program-director.mjs');
    const events = [
        { scene: 1, stage: 1, seconds: 30, text: '雨水沿着窗框滴下。' },
        { scene: 2, stage: 2, seconds: 30, text: '女孩关上门，走到楼梯口。' },
        { scene: 3, stage: 3, seconds: 16, text: '女孩说：“我把钥匙放在桌上了。”' },
        { scene: 3, stage: 3, seconds: 15, text: '男孩说：“好，我等你回来。”' },
        { scene: 4, stage: 3, seconds: 25, text: '女孩回望窗户。' },
        { scene: 5, stage: 4, seconds: 27, text: '男孩拾起桌面上的钥匙。' },
        { scene: 6, stage: 5, seconds: 23, text: '楼道外的雨逐渐停了。' },
    ];
    const script = ['目标时长：90秒', ...events.map(event => event.text)].join('\n');
    const units = frameSourceUnits(script);
    const storyShots = events.map((event, i) => ({
        id: `original-${i}`, scene_id: `scene-${event.scene}`, stage: event.stage,
        source_ids: [units.find(unit => unit.text === event.text)!.id],
    }));
    const scenes = [1, 2, 3, 4, 5, 6].map(n => ({
        id: `scene-${n}`, heading: `第${n}场`,
        source_ids: storyShots.filter(shot => shot.scene_id === `scene-${n}`).flatMap(shot => shot.source_ids),
    }));
    const project = {
        id: 'long-scene-test', title: '雨停', script, assets: [],
        shots: events.map((event, i) => ({id: `shot-${i}`, order: i, sourceBreakdownShotId: storyShots[i].id, duration: event.seconds, scriptSegment: event.text, action: event.text, assetIds: []})),
        frame: {version: 1, programs: [], selectedBreakdownId: 'adopted', breakdownCandidates: [{
            id: 'adopted', sourceText: script, settings: {count: 1, targetDurationSec: 166, density: 'balanced', pacing: {stage_weights: [10, 25, 30, 20, 15]}},
            output: {scenes, shots: storyShots},
        }]},
    } as unknown as ProductionProject;
    const request = director.videoDirectorInput({
        scope: 'script', model: 'seedance2.5', source_script: {title: project.title, text: script},
        production_context: frameProductionContext(project),
        visual_references: [{id: 'ref', alias: '@图片1', kind: 'character', subject: '女孩', purpose: '身份', adopt: '身份', exclude: '文字'}],
    });
    const result = planner.validateVideoProgramOutline({
        overview: '两人分别后雨停', visual_bible: '同一栋建筑', assets: [{index: 1, description: '女孩'}],
        source_dialogue: request.source_dialogue,
        segments: events.map((event,i)=>({title: `动作${i+1}`, duration_sec:event.seconds, brief:event.text, reference_indices:[1],source_ranges:[{unit_id:request.source_units.find((unit:any)=>unit.text.includes(event.text)).id,text:event.text}],approved_shot_indices:[i+1]})),
    }, request);
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    const parts = result.output.segments;
    assert.deepEqual(parts.map((s: any) => [s.scene_index, s.part_index, s.part_count, s.duration_sec]), [
        [1,1,1,30], [2,1,1,30], [3,1,2,16], [3,2,2,15], [4,1,1,25], [5,1,1,27], [6,1,1,23],
    ]);
    assert.equal(parts.reduce((sum: number, s: any) => sum + s.duration_sec, 0), 166);
    for (const [i, event] of events.entries()) {
        const local = planner.videoProgramSegmentRequest(request, result.output, i);
        assert.deepEqual(local.production_context.approved_shots.map((shot: any) => shot.id), [`shot-${i}`]);
        assert.equal(local.shot.description, event.text);
    }
    assert.deepEqual(parts.flatMap((part: any) => part.dialogue_ids), request.source_dialogue.map((line: any) => line.id));
    assert.deepEqual(parts.slice(2,4).map((part: any) => part.dialogue_ids.length), [1,1]);
});
test('one-hour adopted scenes split only at the model limit and survive segment authoring and assembly', async () => {
    const project = longNarrativeProject(), context = frameProductionContext(project);
    const director = await load('video-director.mjs'), planner = await load('video-program-director.mjs');
    const request = director.videoDirectorInput({ scope: 'script', source_script: { title: project.title, text: project.script }, model: 'seedance2.0_vip', production_context: context, visual_references: [{ id: 'reference', alias: '@图片1', kind: 'reference', subject: '人物与行进路径', purpose: '身份与空间', adopt: '保持人物和路径', exclude: '图中文字' }] });
    assert.equal(Object.hasOwn(request.production_context,'scene_structure'),false);
    assert.deepEqual(request.production_context.narrative_scenes.map((scene: any) => scene.stage), [2, 2]);
    const outline = planner.validateVideoProgramOutline({ overview: '按原文顺序完整安排动作与观察', visual_bible: '保持人物身份与同一路径', source_dialogue: [], assets: [{ index: 1, description: '人物与行进路径', adopt: '身份与空间', exclude: '图中文字' }], segments: request.source_units.map((unit: any, index: number) => ({ title: `动作${index + 1}`, duration_sec: 15, reference_indices: [1], source_unit_ids: [unit.id], approved_shot_indices: [index + 1], brief: unit.text })) }, request);
    assert.equal(outline.valid, true, JSON.stringify(outline.errors));
    assert.equal(outline.output.segments.length, 240);
    const authored = outline.output.segments.map((part: any, index: number) => {
        const local = planner.videoProgramSegmentRequest(request, outline.output, index);
        assert.deepEqual(local.production_context.pacing_budget_sec, [0, 3600]);
        assert.deepEqual(local.production_context.narrative_scenes.map((scene: any) => scene.stage), [2, 2]);
        assert.deepEqual(local.production_context.approved_shots.map((shot: any) => shot.id), [`shot-${index}`]);
        const result = planner.validateVideoProgramSegment({ overview: part.brief, global_settings: '同一人物沿既定路径继续动作与观察', camera_system: '统一眼平视场', timeline: [{ duration_sec: 15, reference_indices: [1], action: part.brief, camera: { lens: '35mm', aperture: '人物清楚，后景虚化', position: '人物眼平', framing: '人物及行进路径', support: '稳定器', movement: '按原动作平稳跟随', focus: '人物', stability: '稳定' }, dialogue_ids: [], audio: '原场景环境声和脚步声', text_policy: '无字幕' }], ending_state: '人物停下观察，保持当前位置', restrictions: [], assumptions: [] }, request, outline.output, index);
        assert.equal(result.valid, true, JSON.stringify(result.errors));
        return result.output;
    });
    const result = planner.assembleProgram(outline.output, authored, request);
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    assert.equal(result.output.total_duration_sec, 3600);
    assert.equal(result.output.segments.length, 240);
    assert.equal(new Set(result.output.segments.flatMap((part: any) => part.source_shot_ids)).size, project.shots.length);
    assert.equal(project.frame!.breakdownCandidates![0].output.scenes.length, 2);
});
test('historical breakdowns keep their adopted scenes without inheriting a new structure mode', () => {
    const project = longNarrativeProject();
    project.frame!.scriptSettings = { count: 1, targetDurationSec: 3600, density: 'balanced', pacing: { stage_weights: [0, 100] } };
    const context = frameProductionContext(project);
    assert.equal(Object.hasOwn(context,'scene_structure'),false);
    assert.deepEqual(context.narrative_scenes?.map(scene => [scene.heading, scene.current_duration_sec]), [['路径1', 1800], ['路径2', 1800]]);
    assert.equal(context.approved_shots.length, 240);
    assert.deepEqual(context.approved_shots.map(shot => shot.stage), Array(240).fill(2));
});

test('149秒允许模型按故事做两种不同切段，漏镜头、越界时长、遗漏原文均返回修改原因',async()=>{
    const director=await load('video-director.mjs'),planner=await load('video-program-director.mjs');
    const actions=['门锁响了一下。','小陈推开屋门。','他停在空椅旁。','楼下传来脚步声。','他走到窗边。','楼下的人抬起头。','他扭头冲进楼梯间。','楼下的人走出雨棚。','两人在台阶下隔雨相望。'];
    const shots=actions.map((action,i)=>({id:'shot-'+(i+1),action,source_text:action}));
    const scenes=['空房间','隔窗对望','楼梯口'].map((heading,i)=>({heading,shot_ids:shots.slice(3*i,3*i+3).map(shot=>shot.id)}));
    const request=director.videoDirectorInput({scope:'script',model:'seedance2.5',source_script:{title:'相望',text:actions.join('\n')},
        production_context:{target_duration_sec:149,narrative_scenes:scenes,approved_shots:shots},visual_references:[{id:'ref',kind:'character',alias:'@图片1',subject:'小陈',purpose:'身份',adopt:'身份',exclude:'文字'}]});
    function plan(groups:number[][],durations:number[]){
        return {overview:'失而复见',visual_bible:'保持门口、窗边和楼下的人物位置',assets:[{index:1,description:'小陈'}],source_dialogue:[],
            segments:groups.map((indices,i)=>({title:actions[indices[0]-1],duration_sec:durations[i],approved_shot_indices:indices,reference_indices:[1],brief:indices.map(n=>actions[n-1]).join(''),source_unit_ids:indices.map(n=>request.source_units[n-1].id)}))};
    }
    const alternates=[
        plan([[1,2],[3],[4],[5,6],[7],[8,9]],[21,27,28,18,25,30]),
        plan([[1],[2],[3,4],[5],[6],[7,8],[9]],[14,17,29,21,22,24,22]),
    ];
    for(const draft of alternates){
        const result=planner.validateVideoProgramOutline(draft,request);
        assert.equal(result.valid,true,JSON.stringify(result.errors));
        assert.equal(result.output.allocation_method,'model');
        assert.deepEqual(result.output.segments.map((s:any)=>[s.approved_shot_indices,s.duration_sec]),draft.segments.map(s=>[s.approved_shot_indices,s.duration_sec]));
        assert.equal(result.output.segments.reduce((total:number,s:any)=>total+s.duration_sec,0),149);
    }
    const missing=structuredClone(alternates[0]);missing.segments[0].approved_shot_indices=[2];
    const tooLong=structuredClone(alternates[0]);tooLong.segments[0].duration_sec=31;tooLong.segments[1].duration_sec-=10;
    const gap=structuredClone(alternates[0]);
    Object.assign(gap.segments[0],{source_ranges:[{unit_id:request.source_units[0].id,text:'响了一下。'},{unit_id:request.source_units[1].id,text:actions[1]}]});
    for(const [invalid,reason] of [[missing,/缺少已采用镜头/],[tooLong,/30秒/],[gap,/原文未覆盖完整/]] as const){
        const result=planner.validateVideoProgramOutline(invalid,request);
        assert.equal(result.valid,false);
        assert.match(result.errors.map((e:any)=>e.message).join(' '),reason);
        assert.equal(result.output,undefined);
    }
});
