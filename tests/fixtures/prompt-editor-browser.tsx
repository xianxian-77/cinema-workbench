import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PromptReferenceEditor } from '../../src/renderer/production/frame/PromptReferenceEditor';
import type { ProductionProject } from '../../src/shared/production-types';
import '../../src/renderer/styles.css';
import '../../src/renderer/production/frame/frame.css';
import '../../src/renderer/production/frame/prompt-references.css';
const at = '2026-11-09T14:00:00Z';
const ids = ['asset7', 'asset2', ...Array.from({ length: 10 }, (_, index) => 'asset' + (index + 12))];
const initial = '开场以 @图片2 为角色，保留 @图片1 的光线。\n第二行：镜头缓慢推进，保留雨后的石板和门前的灯。\n' + ids.slice(2).map((_, index) => `背景依次参考 @图片${index + 3}，保持景深与构图。`).join('\n') + '\n' + '长文阅读与编辑应自然换行，不能隐藏引用图片，也不能横向撑开界面。'.repeat(12);
const versions = [{ text: initial, ids }, { text: '第二版仅保留 @图片1 的角色。\n场景改为 @图片2。', ids: ['asset2', 'asset7'] }];
const project: ProductionProject = { id: 'prompt-editor-test', title: '可编辑素材引用', script: '测试', styleGoal: '', brief: '', createdAt: at, updatedAt: at, scriptRevisions: [], references: [], shots: [], timeline: [], musicVolume: 0,
    assets: [...ids].reverse().map(id => ({ id, name: '很长的素材名称·' + id + '·引用名称不得撑破正文'.repeat(4), kind: 'character', description: '角色', prompt: '测试图片', adoptedRevisionId: id + '-v1', revisions: [1, 2].map(number => ({ id: id + '-v' + number, number, prompt: '版本' + number, changeRequest: '', imagePath: `/${id}-v${number}.png`, createdAt: at })) })), };
const calls: Array<{
    action: string;
    payload: Record<string, unknown>;
}> = [];
const changes: string[] = [];
declare global {
    interface Window {
        __promptEditorTest: {
            initial: string;
            calls: typeof calls;
            changes: string[];
        };
    }
}
window.__promptEditorTest = { initial, calls, changes };
window.studio = { call: async (action: string, payload: Record<string, unknown>) => {
        calls.push({ action, payload });
        if (action !== 'production.asset')
            throw Error('Unexpected mocked API: ' + action);
        return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><title>${payload.path}</title><rect width="640" height="400" fill="#51cdbc"/><circle cx="320" cy="200" r="100" fill="#ffdb68"/><text x="40" y="350" font-size="35">${payload.path}</text></svg>`);
    } } as never;
function Harness() {
    const [value, setValue] = useState(initial), [version, setVersion] = useState(0);
    const select = (next: number) => { setVersion(next); setValue(versions[next].text); };
    return <section className="prompt-editor-test-shell" aria-label="视频提示词编辑页面">
    <header><h1>视频提示词</h1><nav><button onClick={() => select(0)}>切换版本 1</button><button onClick={() => select(1)}>切换版本 2</button></nav></header>
    <PromptReferenceEditor project={project} referenceAssetIds={versions[version].ids} value={value} onChange={next => { changes.push(next); setValue(next); }} ariaLabel="完整视频提示词" invalid={false}/>
    <output data-testid="raw-prompt" hidden>{value}</output>
  </section>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
