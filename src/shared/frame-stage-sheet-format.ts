import type {FrameStageSheet} from './frame-types';

type StageSheetEntry = {title?:string; fields:[label:string,value:string][]};
type StageSheetSection = {title:string} & ({text:string}|{entries:StageSheetEntry[]; emptyText?:string});

const numerals='零一二三四五六七八九';
function chineseNumber(number:number):string {
  if(number<10)return numerals[number];
  const unit=number>=10000?10000:number>=1000?1000:number>=100?100:10;
  const name=unit===10000?'万':unit===1000?'千':unit===100?'百':'十';
  const leading=Math.floor(number/unit),rest=number%unit;
  return (number>=10&&number<20?'':chineseNumber(leading))+name+
    (rest?(rest<unit/10?'零':'')+(rest>=10&&rest<20?'一':'')+chineseNumber(rest):'');
}

export function frameStageSheetSections(sheet:FrameStageSheet):StageSheetSection[] {
  const {time,location,events,lighting,environment}=sheet.synopsis;
  return [
    {title:'世界观＋风格概念',text:sheet.worldStyle},
    {title:'故事梗概',entries:[{fields:[['时间：',time],['地点：',location],['事件：',events],['光影画面参数：',lighting],['环境具象状态：',environment]]}]},
    {title:'场景',emptyText:'无',entries:sheet.locations.map(row=>({fields:[['名称：',row.name],['空间：',row.space],['绘图可视细节：',row.details]]}))},
    {title:'道具',emptyText:'无',entries:sheet.props.map(row=>({fields:[['名称：',row.name],['形态：',row.form],['功能可视化细节：',row.functionDetails]]}))},
    {title:'分场段落',entries:sheet.stages.map((row,index)=>({title:`阶段${chineseNumber(index+1)}｜${row.name}`,
      fields:[['核心事件：',row.event],['画面可视描述：',row.visual],['角色表演姿态：',row.performance]]}))},
  ];
}
