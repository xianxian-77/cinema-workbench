import {test} from 'node:test';
import assert from 'node:assert/strict';
import {frameShotProps} from '../src/main/production/frame/shot-props';
import type {FrameBreakdownEntity,FrameBreakdownScene,FrameBreakdownShot} from '../src/shared/frame-types';
const scene=(ids:string[]):FrameBreakdownScene=>({id:'scene',heading:'连续场景',location_id:null,source_ids:['S1','S2','S3'],character_ids:[],prop_ids:ids,action:'移动',dialogue:[],sound:[]});
const shot=(id:string,visual:string,source:string):FrameBreakdownShot=>({id,scene_id:'scene',source_ids:[source],visual,duration_sec:3,dialogue:[],sound:[],continuity:''});
const prop=(id:string,name:string,source_ids:string[]):FrameBreakdownEntity=>({id,name,source_ids,description:'原稿道具'});

test('a shared scene does not attach its later equipment to earlier shots while ongoing carried objects remain',()=>{
 const props=[prop('parcel','木制货箱',['S1','S2','S3']),prop('scope','天文望远镜',['S3'])];
 const shots=[shot('one','她抱住木制货箱。','S1'),shot('two','她把它转向门口。','S2'),shot('three','她将货箱放到天文望远镜旁。','S3')];
 const sources=new Map([['S1','她抱住木制货箱，走出门口。'],['S2','她把它转向门口，小心移过门槛。'],['S3','她把货箱放到天文望远镜旁。']]);
 const result=frameShotProps(shots,[scene(props.map(p=>p.id))],props,sources);
 assert.deepEqual(result.get('one')!.ids,['parcel']);assert.deepEqual(result.get('two')!.ids,['parcel']);assert.deepEqual(result.get('three')!.ids,['parcel','scope']);
 assert.match(result.get('two')!.note!,/未把整场其他道具/);
});

test('later prop introduction within one source paragraph waits for its actual shot',()=>{
 const props=[prop('crate','货箱',['S1']),prop('device','显微镜',['S1'])];
 const shots=[shot('one','她抱起货箱。','S1'),shot('two','她继续向前走。','S1'),shot('three','她把货箱放在显微镜旁。','S1')];
 const result=frameShotProps(shots,[scene(['crate','device'])],props,new Map([['S1','她抱起货箱，继续向前走，随后把货箱放在显微镜旁。']]));
 assert.deepEqual(result.get('one')!.ids,['crate']);assert.deepEqual(result.get('two')!.ids,['crate']);assert.deepEqual(result.get('three')!.ids,['crate','device']);
});

test('source pronouns retain a previously established object even when the visual names only its new support',()=>{
 const props=[prop('watch','怀表',['S1']),prop('plinth','展台',['S2']),prop('lamp','台灯',['S3'])];
 const shots=[shot('one','她拿着怀表。','S1'),shot('two','手缓慢落到展台上。','S2')];
 const result=frameShotProps(shots,[scene(props.map(p=>p.id))],props,new Map([['S1','她拿着怀表。'],['S2','她将它放到展台上，慢慢张开手指。'],['S3','台灯随后亮起。']]));
 assert.deepEqual(result.get('two')!.ids,['watch','plinth']);assert.match(result.get('two')!.note!,/沿用上一镜.*代词或细节承接候选/);
});

test('unseen future props cannot enter an ambiguous detail shot, while established English references survive it',()=>{
 const props=[prop('key','Key',['S1']),prop('lens','Telescope',['S3'])];
 const shots=[shot('one','She holds a key.','S1'),shot('two','Her fingers turn it slowly.','S2')];
 const result=frameShotProps(shots,[scene(['key','lens'])],props,new Map([['S1','She holds a key.'],['S2','Her fingers turn it slowly.'],['S3','She reaches the telescope.']]));
 assert.deepEqual(result.get('two')!.ids,['key']);assert.match(result.get('two')!.note!,/候选/);
 const alone=frameShotProps([shot('one','她低下头。','S1')],[scene(['lens'])],[props[1]],new Map([['S1','她低下头。'],['S3','Telescope']]));
 assert.deepEqual(alone.get('one')!.ids,[],'no earlier object means no pronoun continuity candidate');
});

test('explicit shot prop inclusion and exclusion govern subsequent heuristic carry-over', () => {
 const props = [prop('key', '钥匙', ['S1'])];
 const shots = [shot('one', '她握着钥匙。', 'S1'), shot('two', '手指缓慢转动它。', 'S2')];
 const sources = new Map([['S1', '她握着钥匙。'], ['S2', '手指缓慢转动它。']]);
 shots[0].prop_ids = [];
 const excluded = frameShotProps(shots, [scene(['key'])], props, sources);
 assert.deepEqual(excluded.get('one')!.ids, []); assert.deepEqual(excluded.get('two')!.ids, []);
 shots[0].prop_ids = ['key'];
 const included = frameShotProps(shots, [scene(['key'])], props, sources);
 assert.deepEqual(included.get('two')!.ids, ['key']);
});
