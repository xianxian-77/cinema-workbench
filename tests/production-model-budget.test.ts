import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import type { ProductionOptions, ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject, ProductionTask } from '../src/shared/production-types';
import type { ModelCallMetric } from '../src/shared/model-metrics';
import { instrumentProductionCore } from '../src/main/production/skill-metrics';
import { newFrameState } from '../src/main/production/frame/state';
import { createFrameAutomation } from '../src/main/production/frame/automation';
import { withFrameAutomationContext } from '../src/main/production/frame/automation-context';
import { freezeAutomation, reserveSubmission } from '../src/main/production/draft-core';
import { readFrameState } from '../src/main/production/handlers/frame';
async function fixture(context: {
    after: (cleanup: () => Promise<void>) => void;
}, provider: NonNullable<ProductionOptions['core']['runFrame']>) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'production-model-budget-')), store = new Store(directory);
    context.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
    const project: ProductionProject = { id: 'budget-project', title: 'Isolated budget', brief: '', styleGoal: '', script: 'A person stops.', scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: 1, createdAt: '', updatedAt: '', frame: newFrameState(), automationPolicy: { mode: 'manual', maxSubmissions: 73, maxRetries: 1 } };
    store.put('project', project.id, project);
    const runtime = { store, active: new Map(), queue: { refresh() { } }, getProject: () => store.get<ProductionProject>('project', project.id)!, saveProject: (value: ProductionProject) => { store.put('project', value.id, value); return value; }, uid: () => 'budget-run', timestamp: () => new Date().toISOString(), isClosed: () => true } as unknown as ProductionRuntime;
    const automation = createFrameAutomation(runtime, async () => { throw Error('This fixture cannot dispatch production work'); });
    await automation.action('frame.automation.start', { projectId: project.id, maxSubmissions: 1, maxModelCalls: 1, maxRetries: 1 });
    const core = instrumentProductionCore({ call: async () => undefined, runProduction: async () => ({ text: 'unused' }), runFrame: provider }, store, path.join(directory, 'projects'));
    const manual = () => core.runFrame!(path.join(directory, 'projects', project.id), 'Fixture prompt', {}, { executionContext: { projectId: project.id, stage: 'Fixture', identity: 'budget-run' } });
    const call = () => withFrameAutomationContext(project.id,manual,'budget-run');
    const usage = () => readFrameState(runtime, runtime.getProject(project.id)).automationUsage!;
    const extend = async () => {
        await automation.action('frame.automation.pause', { projectId: project.id });
        return automation.action('frame.automation.resume', { projectId: project.id, budget: { runId: 'budget-run', maxSubmissions: 1, maxModelCalls: 2, maxRetries: 1, projectMaxSubmissions: 73 } });
    };
    return { store, runtime, project, call, manual, usage, extend };
}
test('manual calls are admitted independently of the automatic run without spending its budget', async (context) => {
    let providerCalls=0;
    const f=await fixture(context,async()=>{providerCalls++;return {text:'ok'};});
    await f.manual();
    assert.equal(f.usage().modelCalls,0);
    await f.call();
    await f.manual();
    await assert.rejects(f.call(),/文字调用预算已用完/);
    assert.equal(providerCalls,3);
    assert.equal(f.usage().modelCalls,1);
    assert.equal(f.store.list<ModelCallMetric>('model-call').filter(metric=>metric.frameAutomationRunId==='budget-run').length,1);
});
test('manual media submissions count toward the project limit, not the active automatic run',async(context)=>{
    const f=await fixture(context,async()=>({text:'unused'}));
    const project=f.runtime.getProject(f.project.id);
    const reserve={store:f.store,getProject:()=>f.runtime.getProject(project.id),getTask:(id:unknown)=>f.store.get<ProductionTask>('task',String(id))!,timestamp:()=>''};
    const newTask=(id:string, automatic:boolean)=>{
        const task:ProductionTask={id,projectId:project.id,targetId:'asset',kind:'image',status:'running',prompt:'fixture',inputRevisionIds:[],createdAt:'',updatedAt:''};
        const freeze=()=>freezeAutomation(project,task);
        if(automatic)withFrameAutomationContext(project.id,freeze,'budget-run');else freeze();
        f.store.put('task',id,task);
        return task;
    };
    assert.equal(newTask('manual-first',false).frameAutomationRunId,undefined);
    reserveSubmission(reserve,'manual-first');
    assert.equal(f.usage().submissions,0);
    assert.equal(newTask('automatic',true).frameAutomationRunId,'budget-run');
    reserveSubmission(reserve,'automatic');
    newTask('manual-second',false);
    reserveSubmission(reserve,'manual-second');
    newTask('automatic-excess',true);
    assert.throws(()=>reserveSubmission(reserve,'automatic-excess'),/本轮自动制作已达到提交预算/);
    assert.equal(f.usage().submissions,1);
    assert.equal(f.usage().projectSubmissions,3);
});
test('budget refusals spend no model calls and one additional authorized call continues the same run', async (context) => {
    let providerCalls = 0;
    const f = await fixture(context, async () => { providerCalls++; return { text: 'ok' }; });
    await f.call();
    for (let index = 0; index < 3; index++)
        await assert.rejects(f.call(), /文字调用预算已用完/);
    assert.equal(providerCalls, 1);
    assert.equal(f.usage().modelCalls, 1);
    assert.equal(f.store.list('model-call').length, 1);
    const before = f.runtime.getProject(f.project.id).frame!.automation!;
    await f.extend();
    await f.call();
    const after = f.runtime.getProject(f.project.id).frame!.automation!;
    assert.equal(after.id, before.id);
    assert.equal(after.modelCallBaseline, before.modelCallBaseline);
    assert.equal(providerCalls, 2);
    assert.equal(f.usage().modelCalls, 2);
    assert.equal(f.store.list('model-call').length, 2);
    assert.equal(f.store.list('frame-auto-budget-change').length, 1);
});
test('a real provider failure consumes one call and releases its reservation without counting the later refusal', async (context) => {
    let providerCalls = 0;
    const f = await fixture(context, async () => { if (++providerCalls === 1)
        throw Error('Fixture provider failed'); return { text: 'recovered' }; });
    await assert.rejects(f.call(), /Fixture provider failed/);
    await assert.rejects(f.call(), /文字调用预算已用完/);
    assert.equal(providerCalls, 1);
    assert.equal(f.usage().modelCalls, 1);
    assert.deepEqual(f.store.list<ModelCallMetric>('model-call').map(metric => metric.status), ['failed']);
    await f.extend();
    assert.equal((await f.call()).text, 'recovered');
    assert.equal(providerCalls, 2);
    assert.equal(f.usage().modelCalls, 2);
    assert.deepEqual(f.store.list<ModelCallMetric>('model-call').map(metric => metric.status).sort(), ['completed', 'failed']);
});
test('an active call reserves the final slot while a concurrent budget refusal leaves no metric', async (context) => {
    let providerCalls = 0, release!: () => void, started!: () => void;
    const reached = new Promise<void>(resolve => { started = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    const f = await fixture(context, async () => { providerCalls++; started(); await gate; return { text: 'ok' }; });
    const first = f.call();
    try {
        await reached;
        await assert.rejects(f.call(), /文字调用预算已用完/);
        assert.equal(providerCalls, 1);
        assert.equal(f.store.list('model-call').length, 0);
    }
    finally {
        release();
        await first;
    }
    assert.equal(f.usage().modelCalls, 1);
    assert.equal(f.store.list('model-call').length, 1);
    await f.extend();
    await f.call();
    assert.equal(providerCalls, 2);
    assert.equal(f.usage().modelCalls, 2);
});
test('saving a finished call hands off its reservation before the next admitted microtask', async (context) => {
    let providerCalls = 0;
    const f = await fixture(context, async () => { providerCalls++; return { text: 'ok' }; });
    await f.extend();
    const put = f.store.put.bind(f.store);
    let next: Promise<{
        text: string;
    }> | undefined;
    f.store.put = (kind, id, value) => {
        put(kind, id, value);
        if (kind === 'model-call' && !next)
            next = f.call();
    };
    await f.call();
    assert.ok(next);
    await next;
    assert.equal(providerCalls, 2);
    assert.equal(f.usage().modelCalls, 2);
    assert.equal(f.store.list('model-call').length, 2);
});
