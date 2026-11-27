import {useMemo,useState} from 'react';
import {Copy} from 'lucide-react';
import {promptSceneHeading,promptShotStart,structuredVideoPromptShots,videoPromptLineMatches,videoPromptTimeline} from '../../../shared/video-prompt-timing';

interface Marker {
  start:number;
  kind:'section'|'shot'|'text';
  title:string;
  prefix:string;
  time?:string;
}

const titledLine=/^[^\S\r\n]*(?:【[^】\r\n]+】|(?:风格[＋+ ]*概念|分场描述|故事内容|资产一致性|参考图(?:片)?|参考素材)[^\S\r\n]*[：:])[^\S\r\n]*/gmu;
const referenceLine=/^[^\S\r\n]*[@＠](?:图(?:片)?|视频|音频)[^\S\r\n]*[\d０-９]+/gmu;

function promptSections(prompt:string) {
  const structured=structuredVideoPromptShots(prompt);
  const shots=structured.length?structured:videoPromptLineMatches(prompt,promptShotStart);
  const timing=structured.length?videoPromptTimeline(prompt):[];
  const markers:Marker[]=shots.map((match,index)=>({
    start:match.index,kind:'shot',title:'镜头 '+(match.groups?.number?.normalize('NFKC')??index+1),prefix:match[0],
    ...(timing[index]?{time:`${timing[index].start_sec}–${timing[index].end_sec} 秒`}:{}),
  }));
  for(const match of [...videoPromptLineMatches(prompt,titledLine),...videoPromptLineMatches(prompt,new RegExp(promptSceneHeading.source,'gmu'))]){
    markers.push({start:match.index,kind:'section',title:match[0].trim(),prefix:match[0]});
  }
  // Compact prompts list their reference images together before the first shot.
  const preamble=prompt.slice(0,shots[0]?.index??prompt.length);
  const firstReference=videoPromptLineMatches(preamble,referenceLine)[0];
  if(firstReference && !markers.some(marker=>marker.start<firstReference.index&&/(参考|素材绑定)/u.test(marker.title))){
    markers.push({start:firstReference.index,kind:'section',title:'参考素材',prefix:''});
  }
  markers.sort((a,b)=>a.start-b.start);
  if(markers[0]?.start!==0)markers.unshift({start:0,kind:'text',title:'提示词正文',prefix:''});
  return markers.map((marker,index)=>({...marker,body:prompt.slice(marker.start+marker.prefix.length,markers[index+1]?.start)}));
}

export function VideoRevisionPrompt({prompt,title}:{prompt:string;title:string}) {
  const [opened,setOpened]=useState(false);
  const [copied,setCopied]=useState<'ready'|'done'|'failed'>('ready');
  const sections=useMemo(()=>opened?promptSections(prompt):[],[opened,prompt]);
  async function copy(){
    try{await navigator.clipboard.writeText(prompt);setCopied('done');}catch{setCopied('failed');}
  }
  return <details className="video-revision-prompt" onToggle={event=>{if(event.currentTarget.open)setOpened(true);else setCopied('ready');}}>
    <summary onClick={()=>setOpened(true)}>{title}</summary>
    <div className="video-revision-prompt-body">
      {sections.map(section=><section key={section.start} className="video-revision-prompt-section" data-kind={section.kind} aria-label={section.title}>
        {section.kind!=='text'&&<h4 className="video-revision-prompt-heading">
          <span>{section.prefix||section.title}</span>
          {section.time&&<small className="video-revision-prompt-time">{section.time}</small>}
        </h4>}
        <pre className="video-revision-prompt-text">{section.body}</pre>
      </section>)}
      <button type="button" className="button video-revision-prompt-copy" onClick={()=>void copy()} aria-label="复制提示词原文"><Copy size={14} aria-hidden="true"/><span aria-live="polite">{copied==='done'?'已复制':'复制提示词'}</span></button>
      {copied==='failed'&&<small role="status">复制失败，可选择提示词文字复制。</small>}
    </div>
  </details>;
}
