import test from 'node:test';
import assert from 'node:assert/strict';
import {ensureAssetReferenceImage} from '../src/main/production/frame/asset-reference';
import type {ProductionAsset} from '../src/shared/production-types';

const asset=(kind:'character'|'scene'|'prop',patch:Partial<ProductionAsset>={}):ProductionAsset=>({id:kind,name:kind,kind,description:'',prompt:'',revisions:[],...patch});

test('asset cards are never auto-cropped for downstream generation',async()=>{
 const revision={id:'rev',number:1,imagePath:'/current/card.png',referenceImagePath:'/legacy/crop.png',prompt:'',changeRequest:'',createdAt:''};
 const character=asset('character',{id:'character',revisions:[revision],adoptedRevisionId:'rev'});
 const project={id:'project',assets:[character]};
 assert.equal(await ensureAssetReferenceImage({} as never,project as never,character,revision),'/current/card.png');
});

test('legacy crop metadata cannot replace the currently adopted full asset image',async()=>{
 const revision={id:'rev8',number:8,imagePath:'/current/red-worm-card.png',referenceImagePath:'/legacy/red-worm-crop.png',referenceImagePolicy:'canonical-cell-v1' as const,prompt:'完整角色设定卡',changeRequest:'',createdAt:''};
 const character=asset('character',{id:'character',name:'红色蠕虫',revisions:[revision],adoptedRevisionId:'rev8'});
 const project={id:'project',assets:[character]};
 assert.equal(await ensureAssetReferenceImage({} as never,project as never,character,revision),'/current/red-worm-card.png');
});
