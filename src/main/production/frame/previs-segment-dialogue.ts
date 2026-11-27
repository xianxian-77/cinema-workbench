import {ensure} from '../../core/files';
import type {FrameVideoSegment} from '../../../shared/frame-types';

export function frameSegmentDialogue(segment:FrameVideoSegment) {
  const local=segment.executionPlan?.localRequest as {source_dialogue?:Array<{speaker?:unknown;text?:unknown}>}|undefined;
  // Current plans explicitly record silence as []. Only legacy plans need the local request.
  const dialogue=segment.sourceDialogue??local?.source_dialogue;
  if(!Array.isArray(dialogue))return undefined;
  return dialogue.filter((line):line is {speaker:string;text:string}=>!!line&&typeof line.speaker==='string'&&!!line.speaker.trim()&&typeof line.text==='string'&&!!line.text.trim());
}

export function ensureFrameSegmentDialogue(segment:FrameVideoSegment,prompt:string):void {
  const dialogue=frameSegmentDialogue(segment);
  if(!dialogue)return;
  const expected=new Map<string,number>();
  const sequence:string[]=[];
  for(const line of dialogue){
    const rendered=`${line.speaker}：「${line.text}」`;
    sequence.push(rendered);
    expected.set(rendered,(expected.get(rendered)||0)+1);
  }
  for(const [rendered,count] of expected){
    const actual=prompt.split(rendered).length-1;
    ensure(actual===count,actual?`原对白必须按原说话人和逐字内容出现规定次数：“${rendered}”应出现 ${count} 次，当前出现 ${actual} 次`:`原对白不能删除或改写，应保留：“${rendered}”`);
  }
  let cursor=0;
  for(const rendered of sequence){
    const index=prompt.indexOf(rendered,cursor);
    ensure(index>=0,'原对白顺序与本段原稿不一致，应按原顺序保留说话人和台词');
    cursor=index+rendered.length;
  }
  for(const row of prompt.matchAll(/^[^\S\r\n]*(?:原对白|对白|台词)\s*[：:][^\S\r\n]*(.*)$/gmu)){
    // The director emits every speaker on the same line, with a semicolon between lines of speech.
    for(const match of row[1].matchAll(/(?:^|[；;])\s*([^；;：「」\n]+?)\s*[：:]\s*「([^」\n]+)」/gu)){
      const spoken=match[1].trim()+'：「'+match[2]+'」';
      ensure(expected.has(spoken),'视频提示词加入了本段原稿以外的对白：'+spoken);
    }
  }
}

export const sourceDialogueCatalogSchema={type:'object',additionalProperties:false,required:['source_dialogue'],properties:{source_dialogue:{type:'array',maxItems:2000,items:{type:'object',additionalProperties:false,required:['id','unit_id','speaker','text','occurrence'],properties:{id:{type:'string',maxLength:80},unit_id:{type:'string'},speaker:{type:'string',maxLength:100},text:{type:'string',maxLength:4000},occurrence:{type:'integer',minimum:0,maximum:1000}}}}}};
