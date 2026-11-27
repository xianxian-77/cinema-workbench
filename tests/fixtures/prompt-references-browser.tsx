import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PromptReferenceShelf, PromptReferenceText } from '../../src/renderer/production/frame/PromptReferences';
import { useDialogFocus } from '../../src/renderer/production/shared';
import type { ProductionProject } from '../../src/shared/production-types';
import '../../src/renderer/styles.css';
import '../../src/renderer/production/frame/frame.css';
const at = '2026-11-09T11:00:00Z';
const referenceAssetIds = ['asset7', 'asset2', 'missing', 'asset4', 'asset11', 'asset0', 'asset5', 'asset8', 'asset1', 'asset10', 'asset3', 'asset6'];
const project: ProductionProject = { id: 'prompt-references', title: '素材引用测试', script: '测试', styleGoal: '', brief: '', createdAt: at, updatedAt: at, scriptRevisions: [], references: [], shots: [], timeline: [], musicVolume: 0,
    assets: Array.from({ length: 12 }, (_, index) => ({ id: 'asset' + index, name: index === 2 || index === 7 ? '同名角色' : '很长的素材名称·' + index + '·需要保留完整引用顺序与正确图像'.repeat(5), kind: 'character', description: '角色', prompt: '测试图片', adoptedRevisionId: index === 4 ? undefined : 'asset' + index + '-v1', revisions: [1, 2].map(number => ({ id: 'asset' + index + '-v' + number, number, prompt: '版本' + number, changeRequest: '', imagePath: `/asset${index}-v${number}.png`, createdAt: at })) })), };
const calls: Array<{
    action: string;
    payload: Record<string, unknown>;
}> = [];
declare global {
    interface Window {
        __promptReferencesTest: {
            calls: typeof calls;
            referenceAssetIds: string[];
        };
    }
}
window.__promptReferencesTest = { calls, referenceAssetIds };
window.studio = { call: async (action: string, payload: Record<string, unknown>) => { calls.push({ action, payload }); if (action !== 'production.asset')
        throw Error('Unexpected mocked API: ' + action); return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><title>${payload.path}</title><rect width="640" height="400" fill="#51cdbc"/><circle cx="320" cy="200" r="100" fill="#ffdb68"/><text x="40" y="350" font-size="35">${payload.path}</text></svg>`); } } as never;
function Harness() {
    const [open, setOpen] = useState(true);
    const ref = useDialogFocus<HTMLDivElement>(open, () => setOpen(false));
    return open ? <div ref={ref} className="reference-test-dialog" role="dialog" aria-modal="true" aria-label="视频提示词编辑器" tabIndex={-1}>
    <header><h1>视频提示词</h1><button type="button" onClick={() => setOpen(false)}>关闭编辑器</button></header>
    <PromptReferenceShelf project={project} referenceAssetIds={referenceAssetIds}/>
    <section aria-label="提示词正文"><PromptReferenceText project={project} referenceAssetIds={referenceAssetIds} text={'以 @图片2 为角色，保留 @图片1 的场景光线。缺失素材 @图片3 和未采用素材 @图片4 不应使用其他图片。全角编号 ＠图片１２ 同样保持引用顺序。\n' + '很长的画面描述需要自然换行，不能撑出桌面视窗。'.repeat(22)}/></section>
  </div> : <p>编辑器已关闭</p>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
