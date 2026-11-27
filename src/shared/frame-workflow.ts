import {frameStages,type FrameProjectState,type FrameStage,type FrameState} from './frame-types';

const definitions:Record<FrameStage,{label:string;detail:string;assistantLabel:string;action:string;legacyPanel:number}>={
  script:{label:'剧本',detail:'上传剧本与参考图，设定节奏和时长',assistantLabel:'剧本',action:'frame.script.draft',legacyPanel:0},
  shots:{label:'分场',detail:'按故事阶段整理剧本和画面资料',assistantLabel:'分场',action:'frame.script.breakdown',legacyPanel:2},
  assets:{label:'资产',detail:'准备角色母图与可选氛围图',assistantLabel:'资产',action:'frame.asset.plan',legacyPanel:1},
  prompts:{label:'方案选择',detail:'选择图片＋提示词或白模路线',assistantLabel:'方案选择',action:'frame.program.generate',legacyPanel:3},
  video:{label:'视频生成',detail:'逐段制作与接续',assistantLabel:'视频生成',action:'frame.video.generate',legacyPanel:3},
  edit:{label:'剪辑',detail:'编排素材并导出',assistantLabel:'剪辑',action:'edits.prepare',legacyPanel:4},
};

export const frameWorkflow=frameStages.map(id=>({id,...definitions[id]}));
export const frameStageLabels=Object.fromEntries(frameWorkflow.map(stage=>[stage.id,stage.assistantLabel])) as Record<FrameStage,string>;
export const frameFlowNodes=[
  {id:'script',stages:['script']},
  {id:'branch',stages:['shots','assets']},
  {id:'prompts',stages:['prompts']},
  {id:'video',stages:['video']},
  {id:'edit',stages:['edit']},
] as const satisfies ReadonlyArray<{id:string;stages:readonly FrameStage[]}>;

export function frameStageColumn(stage:FrameStage):number {
  return frameFlowNodes.findIndex(node=>(node.stages as readonly FrameStage[]).includes(stage));
}

export function frameStageProgress(_frame:FrameProjectState|undefined,signatures:Partial<Record<FrameStage,string>>){
  const ready={} as Record<FrameStage,boolean>;
  for(const stage of frameStages){
    const signature=signatures[stage];
    ready[stage]=!!signature;
  }
  return {ready};
}

type StageProgress=Pick<FrameState,'ready'>;

export function frameStageUnlocked(_state:StageProgress|undefined,stage:FrameStage):boolean{
  return frameStages.includes(stage);
}

export function frameAvailableStage(state:StageProgress|undefined,requested:FrameStage):FrameStage{
  return frameStageUnlocked(state,requested)?requested:'script';
}

export function frameLegacyPanel(stage:FrameStage):number{
  return definitions[stage].legacyPanel;
}
