import {test} from 'node:test';
import assert from 'node:assert/strict';
import {frameShotLocations} from '../src/main/production/frame/shot-locations';
import type {FrameBreakdownEntity,FrameBreakdownScene,FrameBreakdownShot} from '../src/shared/frame-types';

const locations:FrameBreakdownEntity[]=[
 {id:'garden',name:'温室内部',description:'玻璃穹顶',source_ids:['S01']},
 {id:'pier',name:'河岸栈桥',description:'木质栈桥',source_ids:['S02']},
 {id:'peak',name:'山顶气象站',description:'建筑内部',source_ids:['S10']},
];
const scene:FrameBreakdownScene={id:'scene',heading:'温室至山顶',location_id:'peak',source_ids:['S01','S02','S09','S10'],character_ids:[],prop_ids:[],action:'移动',dialogue:[],sound:[]};
const shot=(visual:string,source_ids=['S09']):FrameBreakdownShot=>({id:'SH09',scene_id:'scene',source_ids,visual,duration_sec:3,dialogue:[],sound:[],continuity:''});

test('a transition scene does not force early shots into its final location',()=>{
 const resolved=frameShotLocations(shot('人物推开温室的玻璃门。'),scene,locations,'人物推开温室的玻璃门，走向河岸栈桥。');
 assert.deepEqual(resolved.ids,['garden']);
 assert.match(resolved.note!,/其他空间仅作文本核对/);
 const following=frameShotLocations(shot('人物停下脚步，整理背包。'),scene,locations,'人物离开温室，看见河岸栈桥，停下脚步。');
 assert.deepEqual(following.ids,['pier'],'a detail shot receives one stable primary scene');
});

test('source provenance anchors an unnamed detail shot and multiple source locations stay candidates',()=>{
 assert.deepEqual(frameShotLocations(shot('人物按下开关。',['S10']),scene,locations,'人物按下开关。').ids,['peak']);
 const shared=locations.map(location=>({...location,source_ids:['S09']}));
 const ambiguous=frameShotLocations(shot('人物按下开关。'),scene,shared,'人物按下开关。');
 assert.deepEqual(ambiguous.ids,['peak']);assert.match(ambiguous.note!,/其他空间仅作文本核对/);
});

test('the resolver derives names from the supplied list, handles other languages, and marks absent evidence',()=>{
 const spaces=locations.map((location,index)=>({...location,name:['Gallery','Courtyard','Observatory'][index]}));
 assert.deepEqual(frameShotLocations(shot('She exits the gallery.'),scene,spaces,'She crosses from the gallery into the courtyard.').ids,['garden']);
 const unresolved=frameShotLocations(shot('She pauses.'),scene,spaces,'She pauses.');
 assert.deepEqual(unresolved.ids,['peak']);assert.match(unresolved.note!,/缺少逐镜地点依据/);
 const none=frameShotLocations(shot('She pauses.'),scene,[],'She pauses.');assert.deepEqual(none.ids,[]);assert.match(none.note!,/未提供空间清单/);
});
