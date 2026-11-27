import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFrameSourceEvidence,frameSourceContext,frameSourceEvidence,frameSourceUnits,frameSourceSceneTimes,frameTimeMatches} from '../src/shared/frame-source';

const script='微波炉倒计时：抢先一步\n\n第 1 场 厨房台面 DAY\n红虫沿台面爬到盒边，紧紧盯住蛋糕。\n蛾子说：“别碰。”\n第 2 场 冰箱 NIGHT\n冷风吹来，它们一起缩回盒内。';
test('body references retain their original IDs while title and scene context remain separately available',()=>{
 const raw=frameSourceUnits(script), context=frameSourceContext(script);
 assert.deepEqual(context.units,raw);
 assert.deepEqual(context.metadata.map(unit=>[unit.id,unit.kind]),[['S001','title'],['S002','scene-heading'],['S005','scene-heading']]);
 assert.deepEqual(context.body.map(unit=>unit.id),['S003','S004','S006']);
 assert.deepEqual(context.body.map(unit=>unit.text),[raw[2].text,raw[3].text,raw[5].text]);
 assert.deepEqual(frameSourceContext('《雨夜》\r\n'+('😀'.repeat(601))).body.map(unit=>unit.id),['S002','S003']);
});
test('unmarked openings, dialogue and headings with prose on the same line are never silently discarded',()=>{
 for(const opening of ['红虫躲进盒子。','风雨交加','红虫：别碰。','红虫：别动','第 1 场 厨房 DAY，红虫抢先抓住纸角。','第 1 场 厨房 DAY 红虫推开盒盖']) {
  const context=frameSourceContext(`${opening}\n第 2 场 厨房 DAY\n另一只虫走进来。`);
  // A short, punctuation-free opening without an explicit title marker is ambiguous.
  assert.ok(context.body.some(unit=>unit.id==='S001'),opening);
 }
 assert.equal(frameSourceContext('风雨交加\n红虫停在门边。').metadata.length,0);
 assert.equal(frameSourceContext('故事标题\n第 1 场 厨房 DAY\n红虫停在门边。',['故事标题']).metadata[0].kind,'title');
 assert.equal(frameSourceContext('第 1 场 厨房 DAY，红虫抢先抓住纸角。\n蛾子停下。').metadata.length,0);
});
test('legacy title-only citations are labelled as metadata, never replaced by the next story paragraph',()=>{
 const onlyTitle=frameSourceEvidence(script,['微波炉倒计时：抢先一步']);
 assert.equal(onlyTitle.text,'');assert.equal(onlyTitle.metadata[0].kind,'title');
 assert.doesNotMatch(JSON.stringify(onlyTitle),/红虫沿台面/);
 const mixed=frameSourceEvidence(script,['微波炉倒计时：抢先一步\n第 1 场 厨房台面 DAY\n红虫沿台面爬到盒边，紧紧盯住蛋糕。']);
 assert.equal(mixed.text,'红虫沿台面爬到盒边，紧紧盯住蛋糕。');assert.equal(mixed.metadata.length,2);
 assert.equal(frameSourceEvidence(script,['完整原稿之外的一句旧引用']).text,'完整原稿之外的一句旧引用');
});
test('a source evidence reader shares classification across shots without mixing stories, titles or results',()=>{
 const reader=createFrameSourceEvidence(script);
 for(const excerpts of [[],['微波炉倒计时：抢先一步'],['第 1 场 厨房台面 DAY','红虫沿台面爬到盒边，紧紧盯住蛋糕。'],['第 1 场 厨房台面 DAY\r\n第 1 场 厨房台面 DAY','完整原稿之外的一句旧引用']])assert.deepEqual(reader(excerpts),frameSourceEvidence(script,excerpts));
 const result=reader(['第 1 场 厨房台面 DAY']);result.metadata[0].text='外部修改';result.metadata.length=0;
 assert.equal(reader(['第 1 场 厨房台面 DAY']).metadata[0].text,'第 1 场 厨房台面 DAY');
 const prose='故事标题\n角色停下。',withTitle=createFrameSourceEvidence(prose,['故事标题']),withoutTitle=createFrameSourceEvidence(prose);
 assert.equal(withTitle(['故事标题']).text,'');assert.equal(withoutTitle(['故事标题']).text,'故事标题');
 assert.equal(createFrameSourceEvidence('角色停下。')(['故事标题']).text,'故事标题');
 assert.equal(withTitle(['故事标题']).metadata[0].kind,'title');
});
test('story scene labels without a supplied time are context, not mandatory action evidence',()=>{
 const prose='冷冻舞步\n第1场 · 厨房台面\n红虫爬过盒沿。\n第2场 · 冰箱内\n细霜附上虫体。\n第3场 · 冰箱内至微波炉\n人托起盒底。';
 const context=frameSourceContext(prose,['冷冻舞步']);
 assert.deepEqual(context.metadata.map(item=>[item.id,item.kind]),[['S001','title'],['S002','scene-heading'],['S004','scene-heading'],['S006','scene-heading']]);
 assert.deepEqual(context.body.map(item=>item.text),['红虫爬过盒沿。','细霜附上虫体。','人托起盒底。']);
 assert.deepEqual(frameSourceEvidence(prose,['第2场 · 冰箱内'],['冷冻舞步']).metadata.map(item=>item.kind),['scene-heading']);
 for(const line of ['第1场 · 厨房台面 红虫推开盒盖','第1场 · 厨房台面，红虫停下。','第1场 · 红虫：别碰','风雨交加']) assert.ok(frameSourceContext(`${line}\n红虫停下。`).body.some(item=>item.text===line),line);
});

test('generated headings with separate seasonal time labels preserve all four scenes and original body IDs',()=>{
 const prose='《窗边》\n'+['夏日','午后','夜晚','黎明'].map((time,index)=>`第${index+1}场 · 窗台 · ${time}\n角色沿台面移动到第${index+1}处。`).join('\n');
 const context=frameSourceContext(prose);
 assert.deepEqual(context.metadata.map(unit=>unit.id),['S001','S002','S004','S006','S008']);
 assert.deepEqual(context.body.map(unit=>unit.id),['S003','S005','S007','S009']);
 const times=frameSourceSceneTimes(prose);
 assert.deepEqual(context.body.map(unit=>times.get(unit.id)),['夏日','午后','夜晚','黎明']);
 for(const unit of context.body)assert.ok(frameTimeMatches(`窗台 · ${times.get(unit.id)}`,times.get(unit.id)!));
 assert.deepEqual(frameSourceContext('第1场 · 窗台 · 自定时段\n角色停下。').body.map(unit=>unit.id),['S002']);
 for(const line of ['第1场 · 窗台 · 夏日 角色推开盒子','第1场 · 窗台 · 夏日，角色停下。','第1场 · 窗台 · 角色：等等'])assert.ok(frameSourceContext(`${line}\n角色停下。`).body.some(unit=>unit.text===line),line);
});
