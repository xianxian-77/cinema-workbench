import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-ignore Browser-only JavaScript module; exercised through the existing test runner.
import {adoptedCutSources,cutScope,followCutSelections,legacyCutBelongsToPlan} from '../studio-3d/src/cut-sources';

function plan(id:string,revision=1,inSeconds=1,outSeconds=4){
    return {
        projectId:'episode',scope:'shared-legacy-key',state:{readySegmentIds:['segment']},
        program:{id,revision,segments:[{id:'segment',title:'片段',adoptedTaskId:'take',duration:5,adoptedPlayback:{inSeconds,outSeconds}}]},
        videoTasks:[{id:'take',projectId:'episode',targetId:'segment',targetType:'segment',kind:'video',status:'completed',filePath:'take.mp4',frame:{programId:'a'}}],
    };
}

test('different plans with the same segment ids have separate cuts, but edits to the same plan keep its cut',()=>{
    const first=plan('a'),second=plan('b');
    assert.notEqual(cutScope(first),cutScope(second));
    assert.equal(cutScope(first),cutScope(plan('a',2)));
    const draft={clips:adoptedCutSources(first)};
    assert.equal(legacyCutBelongsToPlan(first,draft),true);
    assert.equal(legacyCutBelongsToPlan(second,draft),false);
    assert.equal(legacyCutBelongsToPlan(first,{clips:[{take:'unknown',shot:0}]}),false);
});

test('changing the adopted range of the same take follows its bounds and preserves valid manual cuts',()=>{
    const [source]=adoptedCutSources(plan('a'));
    const [updated]=adoptedCutSources(plan('a',2,2,4.5));
    const draft={clips:[source,{...source,in:1.5,out:3,volume:.4},{...source,in:1.1,out:1.5}]};
    const result=followCutSelections(draft,[updated]);
    assert.equal(result.changed,true);
    assert.deepEqual(result.draft.clips.map((clip:any)=>[clip.in,clip.out,clip.volume]),[[2,4.5,1],[2,3,.4],[2,4.5,1]]);
    assert.equal(followCutSelections(result.draft,[updated]).changed,false);
    assert.equal(followCutSelections(draft,[{...updated,segmentId:'different'}]).changed,false);
});
