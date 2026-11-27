import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';

const runtimeSkillFiles=[
  'resources/frame/content/script-breakdown/SKILL.md',
  'resources/frame/content/script-breakdown/references/contract.md',
  'resources/frame/content/asset-stage/SKILL.md',
  'resources/frame/content/character-assets/SKILL.md',
  'resources/frame/content/blender-previs/SKILL.md',
  'resources/frame/content/blender-previs/references/previs-standard.md',
  'resources/frame/content/openfilm-editor/SKILL.md',
  'resources/frame/video-director.mjs',
  'resources/frame/video-program-director.mjs',
];

test('FRAME runtime skills stay project-agnostic and expose one stage boundary',async()=>{
  const productionTerms=/红虫|灰壳米虫|米虫|蛾子|蛋糕|草莓|微波炉|冰箱|厨房|暴躁/;
  for(const file of runtimeSkillFiles){
    const text=await fs.readFile(file,'utf8');
    assert.doesNotMatch(text,productionTerms,`${file} must not carry the current project's story vocabulary`);
  }
  const contracts=await Promise.all([
    fs.readFile('resources/frame/content/script-breakdown/SKILL.md','utf8'),
    fs.readFile('resources/frame/content/asset-stage/SKILL.md','utf8'),
    fs.readFile('resources/frame/content/character-assets/SKILL.md','utf8'),
    fs.readFile('resources/frame/content/openfilm-editor/SKILL.md','utf8'),
  ]);
  for(const text of contracts)assert.match(text,/阶段|只交付|不.*替|本阶段/);
  const guide=await fs.readFile('docs/frame-skill-contract.md','utf8');
  for(const stage of ['screenplay','scene breakdown','character assets','sets and props','production planning','video generation','editing'])assert.match(guide,new RegExp(stage,'i'));
  assert.doesNotMatch(guide,/九宫格|storyboard/);
});

test('screenplay is uploaded by the user and the removed generation skills are absent',async()=>{
  await assert.rejects(fs.access('resources/frame/content/project-framework/SKILL.md'));
  await assert.rejects(fs.access('resources/frame/content/director-screenplay/SKILL.md'));
  const workflow=await fs.readFile('docs/frame-workflow.md','utf8');
  assert.match(workflow,/Creating a project stores the original script and production settings without calling a script generation model/i);
  assert.match(workflow,/Scene breakdown and asset preparation proceed independently/i);
});
