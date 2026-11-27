import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
import { createAssistantTools } from '../src/main/production/assistant-tools';
import { assistantToolByName, fieldsObject } from '../src/main/production/assistant-tool-definitions';
test('assistant may save ordinary planning notes but must obtain approval before replacing, unlocking, or clearing manual preservation requirements', async () => {
    const project: ProductionProject = { id: 'project', title: 'Approval fixture', brief: '', styleGoal: '', script: 'A person waits.', scriptRevisions: [], timeline: [], musicVolume: 1, createdAt: '', updatedAt: '', assets: [], shots: [], references: [], frame: { version: 1, programs: [{ id: 'program', revision: 2, inputSignature: 'source', scriptText: 'A person waits.', notes: '', createdAt: '', segments: [], manualRequirements: [{ id: 'keep', text: 'Preserve the pause.', locked: true }] }], selectedProgramId: 'program' } };
    const calls: Array<{
        action: string;
        payload?: Record<string, unknown>;
    }> = [];
    const runtime = { getProject: () => project, projectRoot: () => '/isolated-project', getTask: () => { throw Error('No task read expected'); } } as unknown as ProductionRuntime;
    const tools = createAssistantTools(runtime, async (request) => { calls.push(request); return project; });
    const base = { projectId: 'project', programId: 'program', expectedRevision: 2 };
    const validate = fieldsObject(assistantToolByName.get('frame.program.save')!.fields);
    assert.equal(tools.requiresApproval('frame.program.save', { ...base, notes: 'Keep the existing pacing.' }), false);
    await tools.execute('frame.program.save', { ...base, notes: 'Keep the existing pacing.' }, { senderId: 'owner', projectId: 'project' });
    assert.equal(calls.length, 1);
    for (const manualRequirements of [[], [{ id: 'keep', text: 'Preserve the pause.', locked: false }], [{ id: 'keep', text: 'Change the final beat.', locked: true }]]) {
        const input = { ...base, manualRequirements };
        assert.equal(tools.requiresApproval('frame.program.save', input), true);
        await assert.rejects(tools.execute('frame.program.save', input, { senderId: 'owner', projectId: 'project' }), /需要用户确认/);
        assert.throws(() => validate({ ...input, approved: true }), /不接受字段/);
        assert.equal(calls.length, 1);
    }
    await tools.execute('frame.program.save', { ...base, manualRequirements: [] }, { senderId: 'owner', projectId: 'project', approved: true });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].payload?.manualRequirements, []);
});
