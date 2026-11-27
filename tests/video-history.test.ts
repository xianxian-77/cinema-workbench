import test from 'node:test';
import assert from 'node:assert/strict';
import {matchingSegmentIndex,programVersionLabel} from '../studio-3d/src/video-history';

test('cross-plan switching uses source units before repeated source shots',()=>{
  const previous={id:'old-b',title:'中段',sourceShotIds:['shot'],sourceUnitIds:['S002'],sourceRanges:[{unitId:'S002',start:0,end:3}]};
  const segments=[
    {id:'new-a',title:'前段',sourceShotIds:['shot'],sourceUnitIds:['S001'],sourceRanges:[{unitId:'S001',start:0,end:3}]},
    {id:'new-b',title:'中段',sourceShotIds:['shot'],sourceUnitIds:['S002'],sourceRanges:[{unitId:'S002',start:0,end:3}]},
  ];
  assert.equal(matchingSegmentIndex(previous,segments,0),1);
});

test('cross-plan switching falls back to the nearest segment when source metadata cannot distinguish it',()=>{
  const previous={id:'old',sourceShotIds:['shot']};
  const segments=[{id:'a',sourceShotIds:['shot']},{id:'b',sourceShotIds:['shot']}];
  assert.equal(matchingSegmentIndex(previous,segments,0),0);
  assert.equal(matchingSegmentIndex(previous,segments,1),1);
});

test('plan version labels identify the single changed segment instead of repeating the same segment count',()=>{
  const base={id:'v1',revision:1,segments:[
    {id:'a',order:0,title:'S01',prompt:'A',sourceShotIds:['s1'],referenceAssetIds:[]},
    {id:'b',order:1,title:'S02',prompt:'B',sourceShotIds:['s2'],referenceAssetIds:[]},
  ]};
  const changed={...base,id:'v2',revision:2,basedOnProgramId:'v1',segments:[base.segments[0],{...base.segments[1],prompt:'B changed'}]};
  assert.equal(programVersionLabel(changed,[base,changed]),'修改 S02');
});
