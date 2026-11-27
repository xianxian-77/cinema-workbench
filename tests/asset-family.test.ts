import test from 'node:test';
import assert from 'node:assert/strict';
import type {ProductionAsset} from '../src/shared/production-types';
import {assetFamilies} from '../src/renderer/production/frame/asset-family';
const asset=(id:string,parentAssetId?:string,purpose?:ProductionAsset['purpose']):ProductionAsset=>({id,parentAssetId,purpose,name:id,kind:'character',prompt:'',description:'',revisions:[]});
test('all looks, expressions and actions remain reachable in their character family',()=>{
 const assets=[asset('hero'),asset('coat','hero','look'),asset('uniform','hero','look'),asset('smile','hero','expression'),asset('frown','hero','expression'),asset('walk','hero','action'),asset('run','hero','action'),asset('coat-detail','coat','look')];
 const [family]=assetFamilies(assets);
 assert.equal(family.root.id,'hero');assert.equal(family.members.length,8);
 assert.deepEqual(family.members.map(item=>item.id),assets.map(item=>item.id));
});
test('orphan and cyclic imported variants stay browseable rather than disappearing',()=>{
 const assets=[asset('orphan','missing','look'),asset('a','b','expression'),asset('b','a','action')];
 assert.deepEqual(assetFamilies(assets).flatMap(group=>group.members).map(item=>item.id).sort(),['a','b','orphan']);
});
test('library identity groups variants and merged history under the canonical subject despite old parent links',()=>{
 const root=asset('canonical');root.library={role:'subject',traits:{}};
 const merged=asset('previous');merged.library={role:'subject',traits:{},mergedIntoId:'canonical'};
 const variant=asset('state','previous');variant.library={role:'variant',subjectId:'canonical',traits:{material:['crystal']}};
 const families=assetFamilies([root,merged,variant]);
 assert.equal(families.length,1);
 assert.equal(families[0].root.id,'canonical');
 assert.deepEqual(families[0].members.map(item=>item.id),['canonical','previous','state']);
});
