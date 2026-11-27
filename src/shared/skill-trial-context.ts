import type {ProductionProject} from './production-types';
import {frameAssetInEpisode, frameAssetReferenceCurrent, frameAssetAdoptedRevision} from './frame-asset-state';

/** Current episode facts, never a silent excerpt or a substitute for the selected Skill. */
export function skillTrialProjectContext(project: ProductionProject): string {
  const assets = project.assets.filter(asset => frameAssetInEpisode(project, asset)).map(asset => {
    const adopted = frameAssetAdoptedRevision(asset);
    const current = !!adopted && frameAssetReferenceCurrent(project, asset, adopted);
    return {
      id: asset.id, kind: asset.kind, name: asset.name, purpose: asset.purpose,
      description: asset.description,
      status: current ? '当前有效已采用' : adopted ? '已采用但参考版本过期，不作为当前视觉依据' : '设计资料，尚未采用图片',
      prompt: current ? adopted.prompt : asset.prompt,
      ...(current ? {adoptedRevisionId: adopted.id, referenceRevisionId: adopted.id, imagePath: adopted.imagePath} : {}),
    };
  });
  const shots = project.shots.slice().sort((a, b) => a.order - b.order).map(shot => ({
    id: shot.id, order: shot.order, title: shot.title, scriptSegment: shot.scriptSegment,
    scene: shot.scene, timeOfDay: shot.timeOfDay, duration: shot.duration, dialogue: shot.dialogue,
    action: shot.action, cameraMovement: shot.cameraMovement, assetIds: shot.assetIds, prompt: shot.prompt,
  }));
  return [
    `项目：${project.title}`,
    `分集：${project.episodeTitle || `第 ${project.episodeNumber || 1} 集`}（${project.id}）`,
    `创作目标：${project.brief}`,
    `媒介/风格目标：${project.styleGoal}`,
    `画幅：${project.aspectRatio || '16:9'}`,
    '范围：当前分集完整剧本与镜头、项目共用资产及本集氛围图。资产图片只有本次实际上传后才视为已查看；文件路径和文字记录不等于图片输入。',
    '请把这些内容当作当前项目事实，先解释主体、环境、观看位置、尺度层级和环境作用，再按本次试用任务生成或修改提示词；不要把某个项目的特殊尺度写成所有项目的默认规则。',
    `完整剧本：\n${project.script}`,
    `资产与当前采用状态：${JSON.stringify(assets)}`,
    `完整镜头清单：${JSON.stringify(shots)}`,
  ].join('\n');
}
