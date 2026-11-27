import test from 'node:test';
import assert from 'node:assert/strict';
import {timeModelPhase} from '../src/main/core/model-timing';
import {createPromptTiming,interruptPromptTiming,type PromptTiming} from '../src/main/production/frame/prompt-timing';
import type {ModelTimingEvent} from '../src/shared/model-metrics';

test('timing observers cannot alter a model result or hide the original failure',async()=>{
  const broken=()=>{throw Error('diagnostic unavailable');};
  assert.equal(await timeModelPhase('response',broken,async()=>'complete draft'),'complete draft');
  const original=new Error('model disconnected');
  await assert.rejects(timeModelPhase('fallback',broken,async()=>{throw original;}),error=>error===original);
  const events:ModelTimingEvent[]=[];
  await assert.rejects(timeModelPhase('attachments',event=>events.push(event),async()=>{throw original;}));
  assert.deepEqual(events.map(event=>[event.phase,event.state]),[['attachments','started'],['attachments','failed']]);
  assert(events[1].durationMs!>=0);
});

test('prompt timing persists active waits, caps history and recovers unfinished spans',async()=>{
  let persisted:PromptTiming|undefined,release!:()=>void;
  const trace=createPromptTiming(undefined,value=>{persisted=structuredClone(value);});
  const wait=trace.measure('model',2,()=>new Promise<void>(resolve=>{release=resolve;}));
  assert.equal(persisted!.active[0].phase,'model');assert.equal(persisted!.active[0].segmentIndex,2);
  const interrupted=structuredClone(persisted!);
  interruptPromptTiming(interrupted,new Date().toISOString());
  assert.equal(interrupted.active.length,0);assert.equal(interrupted.recent[0].state,'interrupted');
  release();await wait;
  const observe=trace.observe(2),at=new Date().toISOString();
  observe({phase:'queue',state:'started',at});observe({phase:'queue',state:'completed',at});
  for(let index=0;index<150;index++)await trace.measure('validation',index,async()=>true);
  trace.close();assert.equal(persisted!.active.length,0);assert.equal(persisted!.recent.length,128);
  assert(persisted!.recent.every(span=>span.state==='completed'&&span.durationMs!>=0&&span.monotonicDurationMs!>=0));
  const resumed=createPromptTiming(interrupted,()=>{throw Error('disk failure');});
  assert.equal(resumed.timing.runs,2);assert.equal(await resumed.measure('save',2,async()=>42),42);
});
