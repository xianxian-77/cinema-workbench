// The editor and reference selector must agree on where a shot starts in authored text.
export const promptTimeRange = /(?<start>\d+(?:\.\d+)?)(?<separator>(?:[^\S\r\n]*(?:s|秒))?[^\S\r\n]*[-–—~～至][^\S\r\n]*)(?<end>\d+(?:\.\d+)?)(?<unit>[^\S\r\n]*(?:s|秒))/iu;
export const promptShotStart = new RegExp(String.raw`^(?<indent>[^\S\r\n]*)(?<time>${promptTimeRange.source})(?=$|[\s：:]|[\u3400-\u9fff])(?<after>[^\S\r\n]*[：:]?[^\S\r\n]*)`, 'gimu');
export const structuredPromptShotStart = /^(?<indent>[^\S\r\n]*)镜头[^\S\r\n]*(?<number>[\d０-９]+)[^\S\r\n]*[｜|│∣¦](?<camera>[^｜|│∣¦\r\n]*)[｜|│∣¦][^\S\r\n]*(?<duration>[\d０-９]+(?:[.．][\d０-９]+)?)[^\S\r\n]*(?:秒|s|ｓ)[^\S\r\n]*(?<after>[｜|│∣¦])/gimu;
export const promptSceneHeading = /^[^\S\r\n]*(分场[\d０-９零〇一二三四五六七八九十百千万两]*)[^\S\r\n]*[｜|][^\S\r\n]*/u;
const structuredShotLine = /^[^\S\r\n]*镜头[^\S\r\n]*[\d０-９]+[^\S\r\n]*[｜|│∣¦]/gmu;
const closingQuote=new Map(Object.entries({'「':'」','『':'』','“':'”','‘':'’','"':'"'}));

export function videoPromptLineMatches(text:string,pattern:RegExp,dialogueOnly=false):RegExpExecArray[] {
  const matches=[...text.matchAll(pattern)];
  if(!matches.length)return matches;
  const open:{index:number;end:string;dialogue:boolean}[]=[],quoted=new Int32Array(text.length+1);
  for(let index=0;index<text.length;index++){
    const current=open.at(-1),character=text[index];
    if(current?.end===character){
      open.pop();
      if(!dialogueOnly||current.dialogue){quoted[current.index+1]++;quoted[index]--;}
    }else{
      const end=closingQuote.get(character);
      if(end)open.push({index,end,dialogue:character==='「'&&/[：:][^\S\r\n]*$/u.test(text.slice(Math.max(0,index-16),index))});
    }
  }
  let offset=0,depth=0;
  return matches.filter(match=>{
    while(offset<=match.index)depth+=quoted[offset++];
    return depth===0;
  });
}

export function replaceOutsideVideoDialogue(text:string,pattern:RegExp,replace:(match:RegExpExecArray)=>string):string {
  let cursor=0;
  const chunks=videoPromptLineMatches(text,pattern,true).map(match=>{
    const start=match.index;
    const chunk=text.slice(cursor,start)+replace(match);
    cursor=start+match[0].length;
    return chunk;
  });
  return chunks.join('')+text.slice(cursor);
}

export function structuredVideoPromptShots(text:string):RegExpExecArray[] {
  return videoPromptLineMatches(text,structuredPromptShotStart);
}

export function structuredVideoPromptDuration(text:string):number|undefined {
  const shots=structuredVideoPromptShots(text);
  const candidates=videoPromptLineMatches(text,structuredShotLine);
  if(!shots.length&&(!candidates.length||!text.split(/\r?\n/u).some(line=>promptSceneHeading.test(line))))return undefined;
  if(candidates.length!==shots.length)return NaN;
  const seconds=shots.map(match=>Number(match.groups!.duration.normalize('NFKC')));
  return seconds.every(value=>Number.isFinite(value)&&value>0)?Number(seconds.reduce((sum,value)=>sum+value,0).toFixed(9)):NaN;
}

export function videoPromptTimeline(text:string):{start_sec:number;end_sec:number}[] {
  const shots=structuredVideoPromptShots(text);
  if(shots.length){
    let end=0;
    return shots.map(match=>{
      const start=end;
      end=Number((end+Number(match.groups!.duration.normalize('NFKC'))).toFixed(9));
      return {start_sec:start,end_sec:end};
    });
  }
  return videoPromptLineMatches(text,promptShotStart).map(match=>({start_sec:Number(match.groups!.start),end_sec:Number(match.groups!.end)}));
}
