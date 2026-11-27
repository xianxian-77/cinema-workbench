import test from 'node:test';
import assert from 'node:assert/strict';
import {formatProgramError} from '../src/renderer/production/frame/program-error';

test('whole-program validation identifies both the failing segment and shot',()=>{
  const raw='整集方案校验失败：'+JSON.stringify([{code:'video_director.alias',path:'/segments/2/output/timeline/1/reference_aliases',message:'图片编号不在本段内。'}]);
  assert.deepEqual(formatProgramError(raw).reasons,['片段 3 · 镜头 2：图片编号不在本段内。']);
});

const source = {unit_id:'current-notes',origin:'notes',text:'普通多镜生成任务每段5–12秒，一镜到底须另行明确。\n'+ '保留动作与结束状态；不要省略反应。'.repeat(70)+'保留结尾「[{}]」和引号"。'};
const reason = '明确每段一镜到底，但片段内安排了多个镜头';
const constraint = {code:'source_constraint.one_take',path:'/segments',constraint_id:'C0001',source,message:`${reason}；原文 ${source.unit_id}「${source.text}」`};

test('历史 AbortError 使用中断文案而不丢弃原始原因或推断用户主动停止',()=>{
  for(const raw of ['This operation was aborted','AbortError: This operation was aborted.']) {
    assert.deepEqual(formatProgramError(raw),{reasons:['编写已中断，已完成片段保留。'],details:raw});
  }
});

test('宿主前缀中的结构化校验只展示原因，原文与技术详情完整保留且不宣布修复',()=>{
  const raw='当前阶段校验未通过：'+JSON.stringify([constraint]);
  const result=formatProgramError(raw);
  assert.deepEqual(result.reasons,[reason]);assert.equal(result.details,raw);
  assert.doesNotMatch(result.reasons.join(''),/current-notes|C0001|source_constraint|已解决|已修复/);
});

test('多个问题保留全部人话原因和片段定位，重复原因合并，不能把来源内容推断为错误',()=>{
  const raw=JSON.stringify({message:'校验失败',errors:[constraint,{code:'video_program.timing',path:'/segments/2/duration_sec',message:'本段应为 5–12 秒，当前是 16 秒。'},{...constraint}],source:{errors:[{message:'这只是原文'}]}});
  assert.deepEqual(formatProgramError(raw).reasons,[reason,'片段 3：本段应为 5–12 秒，当前是 16 秒。']);
});

test('剥离仅限确切的来源尾注，原因里的画面文字与不同引句不能被误删',()=>{
  const exact={...constraint,code:'source_constraint.screen_text',message:`缺少明确要求的画面文字「请勿入内」；原文 ${source.unit_id}「${source.text}」`};
  assert.deepEqual(formatProgramError(JSON.stringify([exact])).reasons,['缺少明确要求的画面文字「请勿入内」']);
  const mismatch={...constraint,message:'未找到正文；原文 other「重要要求」'};
  assert.deepEqual(formatProgramError(JSON.stringify([mismatch])).reasons,[mismatch.message]);
});

test('未知错误、格式不完整和长消息不丢失尾部信息或擅自诊断',()=>{
  for(const raw of ['请求超时，已保存片段仍保留。', '服务断开\n'+'排查信息。'.repeat(90)+'关键结尾：请核对原任务。', '解析失败：[尚未闭合', '[未知标签] 没有 JSON。']){
    assert.deepEqual(formatProgramError(raw),{reasons:[raw],details:raw});
  }
  const raw=JSON.stringify({opaque:'未识别报告',source:{text:'原文不作为原因'}});
  assert.deepEqual(formatProgramError(raw),{reasons:['未能完成编写，请查看完整错误信息。'],details:raw});
});

test('已知无消息代码仅说明校验类别；未知有消息报告仍保留原消息',()=>{
  assert.deepEqual(formatProgramError(JSON.stringify({errors:[{code:'source_constraint.one_take'}]})).reasons,['一镜到底的镜头安排未通过校验。']);
  assert.deepEqual(formatProgramError(JSON.stringify({error:{code:'provider.unavailable',message:'服务暂时不可用，请稍后继续。'}})).reasons,['服务暂时不可用，请稍后继续。']);
});

test('带括号、转义引号和尾部上下文的完整JSON报告仍可提取并保留原始全文',()=>{
  const raw=`Error: 当前阶段校验未通过：${JSON.stringify([constraint])}\n结束标记`;
  const result=formatProgramError(raw);assert.deepEqual(result.reasons,[reason]);assert.equal(result.details,raw);
});
