import test from 'node:test';
import assert from 'node:assert/strict';
import {configured} from '../src/renderer/app/shared';
import type {Bootstrap} from '../src/shared/types';
test('research configuration treats missing and partial model settings as disconnected',()=>{
 for(const settings of [undefined,{}, {provider:{}},{provider:{baseUrl:'http://localhost',model:'model',hasKey:false}}])assert.equal(configured({settings} as Bootstrap),false);
 assert.equal(configured({settings:{provider:{baseUrl:'http://localhost',model:'model',hasKey:true}}} as Bootstrap),true);
});
