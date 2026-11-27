import test from 'node:test';
import assert from 'node:assert/strict';
import { updateWorkspaceScript } from '../src/main/production/workspace-input';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
function fixture() {
    const project = { id: 'p', title: '保留项目', styleGoal: '', scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: 0.2, createdAt: 'now', updatedAt: 'now', script: '当前剧本正文', brief: '故事', frame: { version: 1, programs: [] } } as ProductionProject;
    let saved = 0;
    const runtime = { getProject: () => project, busyProjects: new Set(), uid: () => 'new', timestamp: () => 'later', saveProject: (value: ProductionProject) => { saved++; return value; } } as unknown as ProductionRuntime;
    return { project, runtime, saves: () => saved };
}
test('manual screenplay edits replace the current manuscript and clear legacy screenplay versions', () => {
    const { project, runtime, saves } = fixture(), text = '完整剧本。'.repeat(4000);
    updateWorkspaceScript('frame.script.draft', { projectId: 'p', text }, runtime);
    assert.equal(project.script, text);
    assert.deepEqual(project.scriptRevisions, []);
    assert.equal(saves(), 1);
});
test('timing edits update the single screenplay settings without creating a version', () => {
    const { project, runtime } = fixture();
    updateWorkspaceScript('frame.script.draft', { projectId: 'p', text: project.script, timing: { density: 'brisk', targetDurationSec: 45, pacing: { stage_weights: [35, 65] } } }, runtime);
    assert.equal(project.script, '当前剧本正文');
    assert.deepEqual(project.frame!.scriptSettings, { count: 1, targetDurationSec: 45, density: 'brisk', pacing: { stage_weights: [35, 65] } });
});
test('editing screenplay timing keeps its pacing while ignoring the retired scene mode', () => {
    const { project, runtime } = fixture();
    const historical={sceneStructure:'five_stage',count:1,targetDurationSec:90,density:'balanced' as const,pacing:{stage_weights:[50,50]}};
    project.frame!.scriptSettings=historical;
    updateWorkspaceScript('frame.script.draft', {projectId:'p',text:project.script,timing:{targetDurationSec:45}}, runtime);
    assert.deepEqual(project.frame!.scriptSettings,{count:1,targetDurationSec:45,density:'balanced',pacing:{stage_weights:[50,50]}});
});
test('empty screenplay input preserves the current manuscript', () => {
    const { project, runtime, saves } = fixture();
    assert.throws(() => updateWorkspaceScript('frame.script.draft', { projectId: 'p', text: '  ' }, runtime), /正文/);
    assert.equal(project.script, '当前剧本正文');
    assert.equal(saves(), 0);
});
