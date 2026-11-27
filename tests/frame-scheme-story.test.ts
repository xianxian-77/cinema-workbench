import assert from 'node:assert/strict';
import test from 'node:test';
import type {ProductionProject} from '../src/shared/production-types';
import type {FrameVideoProgram} from '../src/shared/frame-types';
import {framePlanningStorySignature, frameProgramMatchesPlanningStory} from '../src/main/production/frame/program-inputs';
import {selectFrameProgram} from '../src/main/production/frame/workspace';
import {newFrameState} from '../src/main/production/frame/state';

test('新版方案跟随采用的分场、镜头时长和当前正文，旧结果只能显式选用',()=>{
  const project:ProductionProject={id:'episode',title:'雨',brief:'',styleGoal:'',script:'雨打在窗上。',scriptRevisions:[],references:[],assets:[],
    shots:[{id:'shot',order:1,title:'雨',scriptSegment:'雨打在窗上。',action:'雨落窗台',duration:5,assetIds:[],prompt:'',stale:false}],
    timeline:[],musicVolume:0,createdAt:'',updatedAt:'',frame:{...newFrameState(),selectedBreakdownId:'breakdown-1'}};
  const original=framePlanningStorySignature(project);
  const program:FrameVideoProgram={id:'old',revision:1,inputSignature:'',planningStorySignature:original,scriptText:project.script,notes:'',createdAt:'',segments:[]};
  project.frame!.programs.push(program);
  for(const edit of [
    (draft:ProductionProject)=>{draft.script+='天色渐亮。';},
    (draft:ProductionProject)=>{draft.frame!.selectedBreakdownId='breakdown-2';},
    (draft:ProductionProject)=>{draft.shots[0].duration=8;},
  ]){
    const draft=structuredClone(project);edit(draft);
    const signature=framePlanningStorySignature(draft);
    assert.notEqual(signature,original);
    assert.equal(frameProgramMatchesPlanningStory(draft,program,signature),false);
    const runtime={saveProject:(value:ProductionProject)=>value};
    assert.throws(()=>selectFrameProgram(runtime,draft,{programId:'old',expectedStorySignature:original}),/剧本或分场已变化/);
    assert.throws(()=>selectFrameProgram(runtime,draft,{programId:'old',expectedStorySignature:signature}),/剧本或分场已变化/);
    assert.equal(selectFrameProgram(runtime,draft,{programId:'old'}).frame?.selectedProgramId,'old');
  }
  assert.equal(frameProgramMatchesPlanningStory(project,program,original),true);
});
