import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Context } from '../../src/renderer/production/shared';
import { ReferencePanel } from '../../src/renderer/production/panels/ReferencePanel';
import { VideoSamplingFields, defaultVideoSampling } from '../../src/renderer/pages/VideoSamplingFields';
import type { Bootstrap, SkillRecord } from '../../src/shared/types';
import type { ProductionProject } from '../../src/shared/production-types';
const initial: ProductionProject = { id: 'project', title: '暴躁厨房', brief: '', styleGoal: '', script: '', assets: [], shots: [], references: [], timeline: [], scriptRevisions: [], musicVolume: 0, createdAt: 'now', updatedAt: 'now', skillId: 'kitchen', skillName: '暴躁厨房', skillVersion: '0.1.4', skillSnapshotPath: 'old' };
const skills: SkillRecord[] = ['kitchen', 'insect', 'assets'].map((id, index) => ({ id, title: ['暴躁厨房', '昆虫分析', '资产方法'][index], slug: id, description: '', root: '', version: index ? '0.1.0' : '0.1.5', template: 'film', quality: { human: 'pending', structure: 'passed', behavior: 'passed', coverage: 'partial' }, createdAt: 'now', updatedAt: 'now' }));
declare global {
    interface Window {
        __bindingCalls: Array<{
            action: string;
            payload: Record<string, unknown>;
        }>;
    }
}
window.__bindingCalls = [];
function Harness() {
    const [project, setProject] = useState(initial), [sampling, setSampling] = useState(defaultVideoSampling);
    const act = async (action: string, payload: Record<string, unknown>) => {
        window.__bindingCalls.push({ action, payload });
        if (action === 'skills.bindMany')
            setProject({ ...project, skillVersion: '0.1.5', skillSnapshotPath: 'new', skillBindings: skills.map((skill, index) => ({ id: skill.id, name: skill.title, version: skill.version, hash: skill.id, path: `layers/${index}`, role: index === 0 ? 'project-style' : index === 1 ? 'visual-reference' : 'asset-method', quality: skill.quality })) });
        return true;
    };
    return <Context.Provider value={{ project, act, busy: '', dirty() { }, hasUnsaved: () => false, hasUnsavedScope: () => false } as unknown as React.ContextType<typeof Context>}>
    <ReferencePanel data={{ skills, jobs: [] } as unknown as Bootstrap}/>
    <VideoSamplingFields value={sampling} onChange={setSampling}/><output aria-label="采样提交值">{JSON.stringify(sampling)}</output>
  </Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
