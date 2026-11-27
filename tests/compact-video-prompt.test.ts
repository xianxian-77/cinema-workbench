import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';

interface Field {label:string; prefix:string; value:string; suffix:string; singleLine?:boolean}
interface Section {kind:string; title:string; fields:Field[]}
interface Timing {start:number; end:number}
const source = pathToFileURL(path.resolve('studio-3d/src/compact-video-prompt.js')).href;
const parser = import(source) as Promise<{
  compactVideoPrompt:(text:string)=>Section[]|null;
  shotTiming:(section:Section)=>Timing|null;
  setShotTiming:(sections:Section[],section:Section,range:{start:number|string;end:number|string})=>boolean;
  appendPromptShot:(sections:Section[])=>Section;
  timelineEnd:(sections:Section[])=>number|null;
  splitLegacyTimeline:(text:string)=>{preamble:string;timeline:string}|null;
}>;
const serialize = (sections:Section[]) => sections.flatMap(section=>section.fields)
  .map(input=>input.prefix + input.value + input.suffix).join('');

async function split(text:string) {
  const {compactVideoPrompt} = await parser;
  const sections = compactVideoPrompt(text);
  assert.ok(sections?.length);
  assert.ok(sections.every(section=>section.fields.length > 0));
  assert.equal(serialize(sections),text);
  return sections;
}

test('compact director output gives each reference, story and shot its editable fields',async()=>{
  const lines = [
    '@图片1 为陈师傅参考。',
    '@图片2作为视频氛围参考，仅取光影、色彩与环境质感。',
    '故事内容：陈师傅准备打烊。',
    '两盏灯始终亮着。',
    '无旁白，无音乐。',
    '0-1s 修鞋铺工作台，固定近景；陈师傅看向柜台。',
    '1-4s 修鞋铺玻璃门内，固定中景；陈师傅伸手取下营业牌。原对白：陈师傅：「明天见。」；音效：门铃轻响。',
  ];
  const sections = await split(lines.join('\n'));
  assert.deepEqual(sections.map(section=>section.title),['参考图','故事内容','补充说明','镜头 01','镜头 02']);
  assert.deepEqual(sections[0].fields.map(input=>input.value),lines.slice(0,2));
  assert.equal(sections[1].fields[0].value,'陈师傅准备打烊。');
  assert.equal(sections[2].fields[0].value,lines.slice(3,5).join('\n'));
  assert.deepEqual(sections[4].fields.map(input=>[input.label,input.value]),[
    ['时间段','1-4s'],['镜头内容',lines[6].slice('1-4s '.length)],
  ]);
  sections[3].fields[1].value = sections[3].fields[1].value.replace('修鞋铺工作台，固定近景','柜台前，固定特写');
  assert.equal(serialize(sections),lines.join('\n').replace('修鞋铺工作台，固定近景','柜台前，固定特写'));
});

test('timecodes stay editable with decimals and original whitespace, line breaks and punctuation',async()=>{
  const source = '\r\n　故事内容 :  她打开门。\r\n\r\n  0 – 1.5 秒：门口，跟拍；她向前走。\r\n  保留这个停顿。\r\n1.5–3s　声音: 低语；配乐：无。画面文字：门牌号码。\r\n';
  const sections = await split(source);
  const shot = sections[1];
  assert.equal(shot.fields[0].value,'0 – 1.5 秒');
  assert.equal(shot.fields[1].value,'门口，跟拍；她向前走。\r\n  保留这个停顿。');
  assert.deepEqual(sections[2].fields.map(input=>input.label),['时间段','镜头内容']);
  shot.fields[0].value = '0 – 1.8 秒';
  assert.equal(serialize(sections),source.replace('0 – 1.5 秒','0 – 1.8 秒'));
});

test('quoted directions and ambiguous action prose remain intact',async()=>{
  const source = '0-1s 她回头；他继续写。\n1-3s 原对白：她：「此处写“音效：停”；\n2-3s 别拆开；配乐：合唱。」；他：「明白。」\n音效：翻页。';
  const sections = await split(source);
  assert.equal(sections.length,2);
  assert.equal(sections[0].fields[1].value,'她回头；他继续写。');
  assert.deepEqual(sections[1].fields.map(input=>input.label),['时间段','镜头内容']);
  assert.equal(sections[1].fields[1].value,'原对白：她：「此处写“音效：停”；\n2-3s 别拆开；配乐：合唱。」；他：「明白。」\n音效：翻页。');
});

test('partial generated prompts retain their text while legacy and free prose use the original editor',async()=>{
  const {compactVideoPrompt} = await parser;
  for(const source of ['','\t\r\n','女孩沿楼梯走下。','@图片1 洗碗池里的水开始旋转。','请在 0-1s 停稳。','【素材绑定】\r\n@图1：女孩。\r\n故事内容：女孩走到门口。\n0-5s 跟随 @图1。']) {
    assert.equal(compactVideoPrompt(source),null);
  }
  for(const source of ['0-1s','\r\n  0-1s   \r\n','0-1s 西瓜前，贴地迎拍；红虫靠近。','故事内容：','参考图：＠图２ 为位置参考。\r\n','@图片1 为人物参考。\n','未知开场说明\n＠图２ 为位置参考。\n故事内容：人走近。\n0-6s 保持画面。']) {
    await split(source);
  }
});

test('moving a shot updates only its numeric endpoints and the two shared cuts',async()=>{
  const {setShotTiming, shotTiming, timelineEnd} = await parser;
  const source = '故事内容：开门。\r\n00 秒 至 01.50 秒：门口，固定近景；她走近。\r\n 1.5–3s　机位：门外；动作：她开门。\r\n3 s ~ 5.00 s: 定机；她回头。\r\n';
  const sections = await split(source);
  assert.equal(shotTiming(sections[0]),null);
  assert.deepEqual(shotTiming(sections[2]),{start:1.5,end:3});
  assert.equal(setShotTiming(sections,sections[2],{start:'.75',end:3.25}),true);
  assert.equal(serialize(sections),source.replace('01.50','00.75').replace('1.5–3s','0.75–3.25s').replace('3 s ~','3.25 s ~'));
  assert.equal(timelineEnd(sections),5);
  assert.equal(setShotTiming(sections,sections[3],{start:3.25,end:'5.375'}),true);
  assert.equal(timelineEnd(sections),5.375);
  assert.deepEqual((await split(serialize(sections))).map(shotTiming), sections.map(shotTiming));
});

test('invalid moves reject the entire edit and gaps can be adjusted without moving other shots',async()=>{
  const {setShotTiming, timelineEnd} = await parser;
  const sections = await split('0-2s 她走近。\n2-4s 她开门。\n5-6s 她转身。');
  const original = serialize(sections);
  for (const range of [{start:-1,end:3},{start:4,end:4},{start:3,end:2},{start:2,end:Infinity},
    {start:NaN,end:3},{start:' ',end:3},{start:'0x1',end:3},{start:'1s',end:3},
    {start:0,end:3},{start:1,end:5.1}]) {
    assert.equal(setShotTiming(sections,sections[1],range),false);
    assert.equal(serialize(sections),original);
  }
  assert.equal(setShotTiming(sections,sections[1],{start:2.5,end:4.75}),true);
  assert.equal(serialize(sections),'0-2.5s 她走近。\n2.5-4.75s 她开门。\n5-6s 她转身。');
  assert.equal(timelineEnd(await split('0-0s 停住。')),null);
  assert.equal(timelineEnd(await split('1-4s 她走近。\n3-7s 她转身。')),null);
  assert.equal(timelineEnd([]),null);
});

test('appending uses the previous cut and preserves the preceding text and its line endings',async()=>{
  const {appendPromptShot,shotTiming,timelineEnd} = await parser;
  for(const tail of ['', '\r\n','\r\n\r\n']){
    const source = '故事内容：点灯。\r\n  0 秒 至 0.14 秒：她继续走到门口。' + tail;
    const sections = await split(source);
    const added = appendPromptShot(sections);
    assert.equal(added.title,'镜头 02');
    assert.deepEqual(shotTiming(added),{start:0.14,end:1.14});
    const prefix = source + (tail ? '' : '\r\n') + '0.14 秒 至 1.14 秒 ';
    assert.equal(serialize(sections), prefix);
    const reopened = await split(serialize(sections));
    const fields = reopened.at(-1)!.fields;
    assert.deepEqual(fields.map(f=>f.label),['时间段','镜头内容']);
    fields[1].value = '只见门框；她敲门、等待。';
    assert.equal(serialize(reopened),prefix + '只见门框；她敲门、等待。');
    assert.deepEqual((await split(serialize(reopened))).at(-1)!.fields.map(f=>f.value),fields.map(f=>f.value));
    assert.equal(timelineEnd(reopened),1.14);
  }
});

test('first shot can be created from empty, story-only or free-form content',async()=>{
  const {appendPromptShot,shotTiming,timelineEnd} = await parser;
  const prose = '在门口等待。';
  for(const sections of [[], await split('故事内容：在门口等待。'), [{title:'提示词正文',kind:'',fields:[
    {label:'提示词正文',prefix:'',value:prose,suffix:''},
  ]}]] as Section[][]) {
    const original = serialize(sections);
    const shot = appendPromptShot(sections);
    assert.equal(shot.title,'镜头 01');
    assert.equal(serialize(sections),(original ? original + '\n' : '') + '0-1s ');
    assert.equal(timelineEnd(await split(serialize(sections))),1);
    assert.deepEqual(shotTiming(appendPromptShot(sections)),{start:1,end:2});
  }
});

test('legacy modules keep all text up to the first unquoted shot after the final heading',async()=>{
  const {splitLegacyTimeline,compactVideoPrompt,appendPromptShot} = await parser;
  const preamble = '【参考素材】\r\n@图1：门口。\r\n0-1s 早期说明。\r\n  【表演要求】\r\n她说：“请记住\r\n0-2s 是示例。”\r\n';
  const timeline = '  0 秒 至 2 秒：机位：灯前；动作：她停住。\r\n2~3s 她说：“灯亮了。\r\n【台词中的标题】”。';
  assert.equal(splitLegacyTimeline(preamble),null);
  assert.equal(splitLegacyTimeline('她等候。\n0-1s 她进门。'),null);
  assert.equal(compactVideoPrompt(preamble + timeline),null);
  assert.deepEqual(splitLegacyTimeline(preamble + timeline),{preamble,timeline});
  const reopened = await split(splitLegacyTimeline(preamble + timeline)!.timeline);
  assert.deepEqual(reopened.map(section=>section.title),['镜头 01','镜头 02']);
  assert.equal(preamble + serialize(reopened),preamble + timeline);
  const first = splitLegacyTimeline(preamble + '0-1s ');
  assert.ok(first);
  const shots = await split(first.timeline);
  assert.equal(appendPromptShot(shots).title,'镜头 02');
  const edited = first.preamble + serialize(shots);
  assert.deepEqual(splitLegacyTimeline(edited),{preamble,timeline:'0-1s \n1-2s '});
});

test('structured shots keep editorial numbers, preamble fields and bars in dialogue',async()=>{
  const {shotTiming,timelineEnd} = await parser;
  const source = '\r\n  分场一｜ 门外 \r\n分场描述：守塔人关门。\r\n@图片1：门框。\r\n@视频1 作为运动参考。\r\n资产一致性：门牌不变。\r\n'
    + '  镜头 07 ｜ 窗内近景 ｜  2.50 秒 ｜ 她说：「左｜右」；@图片1。\r\n镜头8｜固定中景｜3.5秒｜她关门。 ｜保留\r\n';
  const sections = await split(source);
  assert.deepEqual(sections.map(section=>section.title),['分场一','分场描述','参考图','资产一致性','镜头 07','镜头 8']);
  assert.deepEqual(sections[2].fields.map(input=>input.value),['@图片1：门框。','@视频1 作为运动参考。']);
  assert.deepEqual(sections[4].fields.map(input=>[input.label,input.value]),[
    ['镜头描述','窗内近景'],['时间段','2.50'],['动作内容','她说：「左｜右」；@图片1。'],
  ]);
  assert.deepEqual(sections.slice(4).map(shotTiming),[{start:0,end:2.5},{start:2.5,end:6}]);
  assert.equal(timelineEnd(sections),6);
  assert.equal(sections[5].fields[2].value,'她关门。 ｜保留');
  const standalone = await split('分场｜侧门\n分场描述：她转身。\n镜头1｜定机｜4秒｜回头。');
  assert.equal(standalone.at(-1)!.title,'镜头 1');
  assert.deepEqual(shotTiming(standalone.at(-1)!),{start:0,end:4});
});

test('style and mixed separators keep two structured shots and preserve older range lines',async()=>{
  const {shotTiming,setShotTiming}=await parser;
  const source='风格＋概念：黑白木刻。\r\n分场二|前门\r\n分场描述：守塔人回屋。\r\n0-5s\r\n'
    +'镜头7|近景｜2秒|第一步。\r\n  0-5s： \r\n另有说明。\r\n镜头8｜中景|3秒｜回屋。\r\n0-5s 需要保留的旧动作。\r\n0-5s';
  const sections=await split(source);
  assert.deepEqual(sections.map(section=>section.title),['风格＋概念','分场二','分场描述','镜头 7','镜头 8']);
  assert.deepEqual(sections.slice(-2).map(shotTiming),[{start:0,end:2},{start:2,end:5}]);
  assert.deepEqual(sections[3].fields.slice(2).map(field=>field.value),['第一步。','另有说明。']);
  assert.equal(sections[4].fields[2].value,'回屋。\r\n0-5s 需要保留的旧动作。');
  assert.equal(setShotTiming(sections,sections[4],{start:2,end:6}),true);
  assert.equal(serialize(sections),source.replace('中景|3秒','中景|4秒'));
  const unheaded=await split('0-5s\n镜头7|近景|2秒|第一步。\n镜头8|中景|3秒|回屋。');
  assert.deepEqual(unheaded.map(section=>section.title),['镜头 7','镜头 8']);
});

test('old prompts separate real shots from settings and a blank range even with mixed typography',async()=>{
  const {shotTiming,setShotTiming}=await parser;
  const {structuredVideoPromptDuration}=await import('../src/shared/video-prompt-timing');
  const source='@图片1 固定物体外形。\n资产一致性：保持原比例。\n\n镜头１ │ 低位中景 ∣ ３ 秒 ¦ 向前移动。\n镜头2 ｜ 近景 | ２ 秒 │ 停下。\n0-5s';
  const sections=await split(source),shots=sections.filter(section=>section.kind==='shot');
  assert.deepEqual(shots.map(shotTiming),[{start:0,end:3},{start:3,end:5}]);
  assert.equal(shots[1].fields[2].value,'停下。');
  assert.equal(serialize(sections),source);
  assert.equal(structuredVideoPromptDuration(source),5);
  assert.equal(setShotTiming(sections,shots[0],{start:0,end:2.5}),true);
  assert.equal(serialize(sections),source.replace('３ 秒','2.5 秒').replace('２ 秒','2.5 秒'));
});

test('the editor and host ignore shot-shaped lines inside verbatim dialogue',async()=>{
  const {shotTiming}=await parser;
  const {structuredVideoPromptDuration,videoPromptTimeline}=await import('../src/shared/video-prompt-timing');
  const speech='她念出纸条：「第一行。\n镜头99｜纸上的指令｜20秒｜原样读出。\n最后一行。」';
  const shots=`镜头7｜近景｜2秒｜${speech}\n镜头8｜中景｜3秒｜她放下纸条。`;
  for(const heading of ['','分场二 ｜门外\n分场描述：她念出纸条。\n']){
    const source=heading+shots,sections=await split(source);
    const actual=sections.filter(section=>section.kind==='shot');
    assert.deepEqual(actual.map(section=>section.title),['镜头 7','镜头 8']);
    assert.equal(actual[0].fields[2].value,speech);
    assert.equal(actual[0].fields[2].singleLine,false);
    assert.equal(serialize(sections),source);
    assert.deepEqual(actual.map(shotTiming),[{start:0,end:2},{start:2,end:5}]);
    assert.equal(structuredVideoPromptDuration(source),5);
    assert.deepEqual(videoPromptTimeline(source),[{start_sec:0,end_sec:2},{start_sec:2,end_sec:5}]);
  }
});

test('structured cut edits preserve the surrounding cuts and rewrite only affected durations',async()=>{
  const {setShotTiming,shotTiming,timelineEnd} = await parser;
  const source = '分场二｜前门\n分场描述：守塔人回屋。\n镜头7｜近景｜00.10秒｜转身。\n镜头8｜中景｜0.20秒｜走近。\n镜头9｜远景｜ 0.70 秒 ｜进门。';
  const sections = await split(source);
  const shots = sections.slice(2);
  assert.deepEqual(shots.map(shotTiming),[{start:0,end:0.1},{start:0.1,end:0.3},{start:0.3,end:1}]);
  for (const [index,start,end] of [[0,0.01,0.1],[1,0,0.4],[1,0.15,1],[2,0.3,0.3]]) {
    assert.equal(setShotTiming(sections,shots[index],{start,end}),false);
    assert.equal(serialize(sections),source);
  }
  assert.equal(setShotTiming(sections,shots[1],{start:'.15',end:'0.45'}),true);
  const expected = source.replace('00.10','00.15').replace('0.20','0.30').replace('0.70','0.55');
  assert.equal(serialize(sections),expected);
  assert.equal(timelineEnd(sections),1);
  assert.equal(setShotTiming(sections,shots[2],{start:.45,end:'1.125'}),true);
  assert.equal(serialize(sections),expected.replace('0.55','0.675'));
  assert.equal(timelineEnd(sections),1.125);
  assert.deepEqual((await split(serialize(sections))).slice(2).map(shotTiming),shots.map(shotTiming));
});

test('adding a structured shot continues the serialized numbering and format',async()=>{
  const {appendPromptShot,shotTiming} = await parser;
  const preamble = '分场｜门外\r\n分场描述：她停住。';
  for (const [source,number,start,end] of [[preamble,'1',0,1],[preamble+'\r\n镜头09｜近景｜0.14秒｜停住。','10',.14,1.14]] as const) {
    const sections = await split(source);
    const added = appendPromptShot(sections);
    assert.equal(added.title,'镜头 '+number);
    assert.equal(serialize(sections),source+'\r\n镜头'+number+'｜｜1秒｜');
    assert.deepEqual(shotTiming((await split(serialize(sections))).at(-1)!),{start,end});
  }
});
