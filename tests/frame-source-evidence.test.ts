import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import path from 'node:path';

const load=()=>import(pathToFileURL(path.resolve('resources/frame/source-evidence.mjs')).href);

test('source evidence binds repeated clauses by occurrence and reports missing middle or ending evidence',async()=>{
 const {validateSourceEvidence}=await load(),source='甲前进。乙停下。甲前进。丙离开。';
 const review=validateSourceEvidence({source,output:{scenes:'甲先前进，随后停下观察，最后再次前进。'},items:[
  {aspect:'event',source_quote:'甲前进。',occurrence:0,status:'addressed',detail:'第一次前进',evidence:[{field:'scenes',quote:'甲先前进'}]},
  {aspect:'event',source_quote:'乙停下。',occurrence:0,status:'missing',detail:'中段没有停下的表演',evidence:[]},
  {aspect:'event',source_quote:'甲前进。',occurrence:1,status:'addressed',detail:'第二次前进',evidence:[{field:'scenes',quote:'再次前进'}]},
 ]});
 assert.equal(review.invalid.length,0);
 assert.deepEqual(review.uncovered.map((item:any)=>item.text),['乙停下。','丙离开。']);
 assert.deepEqual(review.checks.map((item:any)=>[item.source_quote,item.occurrence,item.clause_index]),[['甲前进。',0,0],['乙停下。',0,1],['甲前进。',1,2]]);
 assert.equal(review.status,'needs_attention');
});

test('source evidence rejects invented quotations and result text that is absent from the declared field',async()=>{
 const {validateSourceEvidence}=await load();
 const review=validateSourceEvidence({source:'甲推门。乙回头。',output:{scenes:'甲推门后停下。'},items:[
  {aspect:'event',source_quote:'甲跳窗。',occurrence:0,status:'addressed',detail:'伪原文',evidence:[{field:'scenes',quote:'甲推门'}]},
  {aspect:'event',source_quote:'甲推门。',occurrence:0,status:'addressed',detail:'结果伪证据',evidence:[{field:'scenes',quote:'乙回头'}]},
 ]});
 assert.equal(review.invalid.length,2);
 assert.match(review.invalid.map((item:any)=>item.reason).join('\n'),/不存在[\s\S]*不在字段/u);
 assert(review.uncovered.length>0);
});
