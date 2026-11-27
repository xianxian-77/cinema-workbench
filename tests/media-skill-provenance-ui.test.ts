import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {ProductionTask} from '../src/shared/production-types';
import {mediaSkillStatus,MediaGenerationDetails,imageRevisionTask} from '../src/renderer/production/MediaGenerationDetails';
const task=(patch:Partial<ProductionTask>={}):ProductionTask=>({id:'task',projectId:'p',kind:'image',targetId:'asset',status:'running',submissionState:'not-submitted',prompt:'draft',inputRevisionIds:[],createdAt:'',updatedAt:'',...patch});
test('Skill来源明确区分等待、正在应用、暂停、失败、未绑定与历史未知状态',()=>{
  assert.match(mediaSkillStatus(undefined),/未记录/);assert.match(mediaSkillStatus(undefined,'/projects/p/uploads/asset/image.png'),/手工上传或项目导入/);assert.match(mediaSkillStatus(undefined,'/projects/p/generated/image.png'),/历史版本或项目导入/);assert.match(mediaSkillStatus(task()),/等待读取/);
  const event={id:'event',type:'skill',status:'running' as const,message:'reading',createdAt:''};
  assert.match(mediaSkillStatus(task({events:[event]})),/正在应用/);assert.match(mediaSkillStatus(task({events:[event],queuePaused:true})),/已暂停/);assert.match(mediaSkillStatus(task({events:[event],status:'failed'})),/未完成/);
  assert.match(mediaSkillStatus(task({status:'completed',skillSnapshotPath:'old'})),/历史任务未记录/);
  assert.match(mediaSkillStatus(task({skillApplication:{status:'unbound',projectId:'p',binding:'',basePrompt:'base',appliedAt:''}})),/未绑定 Skill/);
  const html=renderToStaticMarkup(React.createElement(MediaGenerationDetails,{task:task()}));assert.match(html,/尚未记录最终提交/);assert.doesNotMatch(html,/已应用|实际提交提示词/);
});
test('图片来源只按当前显示的图片匹配任务，不能回退到最近任务',()=>{
  const revision={id:'r',number:1,imagePath:'/old.png',prompt:'old',changeRequest:'',createdAt:''};
  assert.equal(imageRevisionTask([task({filePath:'/new.png'})],'asset',revision),undefined);
  assert.equal(imageRevisionTask([task({filePath:'/old.png',targetId:'other'})],'asset',revision),undefined);
  assert.equal(imageRevisionTask([task({id:'old',filePath:'/old.png'})],'asset',revision)?.id,'old');
});

test('实际已提交与仅应用Skill未提交的提示词明确分开',()=>{
  const applied={status:'applied' as const,projectId:'p',binding:'',skillName:'电影风格',skillVersion:'0.1.3',basePrompt:'base',appliedAt:''};
  const render=(patch:Partial<ProductionTask>)=>renderToStaticMarkup(React.createElement(MediaGenerationDetails,{task:task({skillApplication:applied,...patch})}));
  assert.match(render({status:'failed'}),/已整理的提示词（尚未提交）/);assert.doesNotMatch(render({status:'failed'}),/实际提交提示词/);
  assert.match(render({status:'cancelled'}),/已整理的提示词（尚未提交）/);
  assert.match(render({submissionState:'submitting'}),/本次请求提示词（提交结果待确认）/);
  assert.match(render({status:'unknown',submissionState:'unknown'}),/本次请求提示词（提交结果待确认）/);
  assert.match(render({submissionState:'submitted'}),/实际提交提示词/);
  const rejected=render({status:'failed',submissionState:'not-submitted',budgetReservation:{submission:1,reservedAt:''}});
  assert.match(rejected,/本次请求提示词/);assert.doesNotMatch(rejected,/尚未提交|实际提交提示词/);
  assert.match(render({status:'cancelled',submissionState:'confirmed-not-submitted',budgetReservation:{submission:1,reservedAt:''}}),/已确认未提交/);
});
