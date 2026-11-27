import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assistantLimits } from '../src/shared/assistant-limits';
import { assistantToolByName, assistantToolDefinitions, fieldsObject } from '../src/main/production/assistant-tool-definitions';

const tool = (name: string) => {
  const definition = assistantToolByName.get(name);
  assert.ok(definition, `缺少工具定义 ${name}`);
  return definition;
};

test('工具目录中的名称唯一', () => {
  assert.equal(new Set(assistantToolDefinitions.map((item) => item.name)).size, assistantToolDefinitions.length);
});

test('FRAME resume exposes explicit complete budget totals under the existing approval contract',()=>{
 const definition=tool('frame.automation.resume'),resume=fieldsObject(definition.fields);
 assert.equal(definition.approval,true);
 assert.deepEqual(resume({projectId:'p'}),{projectId:'p'});
 const payload={projectId:'p',budget:{runId:'run',maxSubmissions:700,maxModelCalls:900,maxRetries:4,projectMaxSubmissions:1200}};
 assert.deepEqual(resume(payload),payload);
 assert.throws(()=>resume({...payload,budget:{runId:'run',maxSubmissions:700}}),/缺少字段/);
 assert.throws(()=>resume({...payload,budget:{...payload.budget,maxModelCalls:NaN}}),/数字字段/);
 assert.throws(()=>resume({...payload,budget:{...payload.budget,reset:true}}),/不接受字段/);
});

test('FRAME planning settings can be saved without a segment prompt through the assistant tool contract',()=>{
 const save=fieldsObject(tool('frame.program.save').fields),payload={projectId:'p',programId:'program',notes:'',planningReferenceAssetIds:[]};
 assert.deepEqual(save(payload),payload);assert.deepEqual(save({...payload,segmentId:'segment',prompt:'本段完整提示词'}),{...payload,segmentId:'segment',prompt:'本段完整提示词'});
 const generate=fieldsObject(tool('frame.program.generate').fields),input={projectId:'p',referenceAssetIds:['asset-a','asset-b']};assert.deepEqual(generate(input),input);
});

test('助手工具的阶段权重接受任意正长度，仍校验每项为 0–100 的整数',()=>{
 const create=fieldsObject(tool('projects.create').fields);
 const frameConfig={settings:{count:1,targetDurationSec:90,density:'balanced',pacing:{stage_weights:[10,10,15,15,15,15,20]}},notes:''};
 const created=(input:unknown)=>(create(input) as {frameConfig?:typeof frameConfig}).frameConfig;
 assert.deepEqual(created({title:'七阶段项目',brief:'故事',frameConfig}),frameConfig,'a seven-stage weight array is accepted');
 assert.deepEqual(created({title:'三阶段项目',brief:'故事',frameConfig:{...frameConfig,settings:{...frameConfig.settings,pacing:{stage_weights:[30,30,40]}}}})?.settings?.pacing.stage_weights,[30,30,40]);
 assert.throws(()=>create({title:'空权重',brief:'故事',frameConfig:{...frameConfig,settings:{...frameConfig.settings,pacing:{stage_weights:[]}}}}),/列表至少需要 1 项/,'an empty weight list is rejected');
 assert.throws(()=>create({title:'越界权重',brief:'故事',frameConfig:{...frameConfig,settings:{...frameConfig.settings,pacing:{stage_weights:[10,10,15,15,15,15,101]}}}}),/数字字段超出允许范围/,'a weight above 100 is rejected');
 assert.throws(()=>create({title:'小数权重',brief:'故事',frameConfig:{...frameConfig,settings:{...frameConfig.settings,pacing:{stage_weights:[10,10,15,15,15,15,20.5]}}}}),/数字字段超出允许范围/,'a fractional weight is rejected');
});

test('工具目录中的每个定义都有名称与描述', () => {
  assert.equal(
    assistantToolDefinitions.every((item) => item.name.length > 0 && item.description.length > 0),
    true,
  );
});

test('标记为需要审批的工具一定是写操作', () => {
  assert.equal(
    assistantToolDefinitions.every((item) => !item.approval || item.mutates),
    true,
  );
});

test('核心学习类工具覆盖训练与技能全流程', () => {
  const core = assistantToolDefinitions.filter((item) => item.core).map((item) => item.name);
  assert.ok(core.includes('jobs.create'));
  assert.ok(core.includes('skills.review'));
  assert.ok(core.includes('library.publish'));
});

test('每个工具定义的字段都带有说明文字', () => {
  assert.equal(
    assistantToolDefinitions.every((item) =>
      Object.values(item.fields).every((field) => field.description.length > 0),
    ),
    true,
  );
});

test('参数对象校验会拒绝非对象输入', () => {
  assert.throws(() => fieldsObject({})(null), /操作参数必须是对象/);
});

test('参数对象校验会拒绝未知字段名', () => {
  const validator = fieldsObject({ projectId: tool('projects.get').fields.projectId });
  assert.throws(() => validator({ projectId: 'p1', extra: 1 }), /此操作不接受字段 extra/);
});

test('参数对象校验会拒绝缺少必填字段', () => {
  const validator = fieldsObject({ title: tool('projects.create').fields.title });
  assert.throws(() => validator({}), /缺少字段 title/);
});

test('参数对象校验会跳过可省略字段', () => {
  const validator = fieldsObject({ projectId: tool('projects.get').fields.projectId });
  assert.deepEqual(validator({ projectId: 'p1' }), { projectId: 'p1' });
});

test('参数对象校验会保留校验后的字段值', () => {
  const validator = fieldsObject({ projectId: tool('projects.get').fields.projectId });
  assert.deepEqual(validator({ projectId: 'p1' }), { projectId: 'p1' });
});

test('字符串字段拒绝空白内容', () => {
  const validator = fieldsObject({ title: tool('projects.create').fields.title });
  assert.throws(() => validator({ title: '   ' }), /文字字段无效/);
});

test('字符串字段拒绝超长内容', () => {
  const validator = fieldsObject({ title: tool('projects.create').fields.title });
  assert.throws(() => validator({ title: 'a'.repeat(121) }), /文字字段无效/);
});

test('字符串字段允许显式留空的场景', () => {
  const validator = fieldsObject({ brief: tool('projects.create').fields.brief });
  assert.deepEqual(validator({ brief: '' }), { brief: '' });
});

test('枚举字段拒绝列表外的取值', () => {
  const validator = fieldsObject({ aspectRatio: tool('projects.create').fields.aspectRatio });
  assert.throws(() => validator({ aspectRatio: '4:3' }), /字段仅支持/);
});

test('数值字段拒绝超出范围的值', () => {
  const validator = fieldsObject({ concurrency: tool('assets.produce').fields.concurrency });
  assert.throws(() => validator({ concurrency: 9 }), /数字字段超出允许范围/);
});

test('数值字段拒绝非整数取值', () => {
  const validator = fieldsObject({ concurrency: tool('assets.produce').fields.concurrency });
  assert.throws(() => validator({ concurrency: 1.5 }), /数字字段超出允许范围/);
});

test('数值字段拒绝非数字取值', () => {
  const validator = fieldsObject({ concurrency: tool('assets.produce').fields.concurrency });
  assert.throws(() => validator({ concurrency: '2' }), /数字字段超出允许范围/);
});

test('布尔字段拒绝字符串取值', () => {
  const validator = fieldsObject({ confirmed: tool('references.confirm').fields.confirmed });
  assert.throws(() => validator({ confirmed: 'yes' }), /需要布尔值/);
});

test('列表字段拒绝超过上限的元素', () => {
  const validator = fieldsObject({ assetIds: tool('assets.produce').fields.assetIds });
  assert.throws(() => validator({ assetIds: Array.from({length: 201}, (_, index) => `a${index}`) }), /列表格式无效或过长/);
});

test('列表字段逐项执行元素校验', () => {
  const validator = fieldsObject({ assetIds: tool('assets.produce').fields.assetIds });
  assert.throws(() => validator({ assetIds: ['ok', 1] }), /文字字段无效/);
});

test('计划工具限制步骤数量上限', () => {
  const steps = tool('execution.plan').fields.steps;
  assert.throws(() => steps.validate(Array.from({length: 13}, () => ({title: '步骤', status: 'pending'}))), /列表格式无效或过长/);
});

test('计划工具限制交付清单数量上限', () => {
  const requirements = tool('execution.plan').fields.requirements;
  assert.ok(requirements);
  assert.equal(assistantLimits.requestRequirements, 12);
});

test('计划工具拒绝未知步骤状态', () => {
  const steps = tool('execution.plan').fields.steps;
  assert.throws(() => steps.validate([{title: '步骤', status: 'done'}]), /字段仅支持/);
});

test('执行目标工具拒绝空字符串', () => {
  const validator = fieldsObject({ objective: tool('execution.objective').fields.objective });
  assert.throws(() => validator({ objective: '' }), /文字字段无效/);
});

test('审批答复工具只接受允许的决定', () => {
  const validator = fieldsObject({ decision: tool('approval.respond').fields.decision });
  assert.throws(() => validator({ decision: 'later' }), /字段仅支持/);
});

test('编辑操作类型被限定在受支持的集合内', () => {
  const operations = tool('edits.save').fields.operations;
  assert.throws(() => operations.validate([{type: 'explode'}]), /字段仅支持/);
});

test('项目范围读取支持全部呈现模式', () => {
  const scope = tool('projects.get').fields.scope;
  assert.deepEqual(scope.validate('all'), 'all');
  assert.throws(() => scope.validate('everything'), /字段仅支持/);
});

test('草稿自检阶段被限定在四个阶段内', () => {
  const stage = tool('automation.checkpoint').fields.stage;
  assert.throws(() => stage.validate('final'), /字段仅支持/);
});

test('并发数上限在三以内', () => {
  const concurrency = tool('videos.produce').fields.concurrency;
  assert.deepEqual(concurrency.validate(3), 3);
  assert.throws(() => concurrency.validate(4), /数字字段超出允许范围/);
});

test('任务确认的解决方式限定在三种取值内', () => {
  const resolution = tool('tasks.confirm').fields.resolution;
  assert.deepEqual(resolution.validate('not-submitted'), 'not-submitted');
  assert.throws(() => resolution.validate('unknown'), /字段仅支持/);
});

test('助手没有项目框架入口，新建项目不要求框架', () => {
  assert.equal(assistantToolByName.has('projects.framework.preview'), false);
  assert.equal(assistantToolByName.has('projects.framework.update'), false);
  assert.deepEqual(fieldsObject(tool('projects.create').fields)({title:'直接创建'}), {title:'直接创建'});
});

test('assistant project edits retain full stories',()=>{
 const update=fieldsObject(tool('projects.update').fields),brief='景'.repeat(100000);
 assert.equal((update({id:'p',patch:{brief}}) as {patch:{brief:string}}).patch.brief,brief);
});
