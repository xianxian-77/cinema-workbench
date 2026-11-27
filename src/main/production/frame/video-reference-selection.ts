import {promptSceneHeading,promptShotStart,structuredPromptShotStart,replaceOutsideVideoDialogue,videoPromptLineMatches} from '../../../shared/video-prompt-timing';

export function frameReferenceDeclarationRange(lines: string[]) {
  const start=lines.findIndex(line=>/^\s*【素材绑定】\s*$/.test(line));
  const end=start<0?-1:lines.findIndex((line,index)=>index>start&&(
    /^\s*(?:【[^】]+】\s*$|(?:故事内容|分场描述)[^\S\r\n]*[：:])/u.test(line) || promptSceneHeading.test(line) || line.search(promptShotStart) === 0 || line.search(structuredPromptShotStart) === 0
  ));
  return {start,end};
}

export function selectFrameReferences(prompt:string, referenceIds:string[]) {
  const invalid=(message:string):never=>{throw Object.assign(new Error(message),{code:'VIDEO_REFERENCE_MISMATCH',status:422});};
  if(typeof prompt!=='string'||!prompt.trim()||!Array.isArray(referenceIds)||new Set(referenceIds).size!==referenceIds.length||referenceIds.some(id=>typeof id!=='string'||!id))invalid('当前片段素材清单无效，请检查提示词与引用');
  prompt=replaceOutsideVideoDialogue(prompt,/[@＠]图(?:片)?[ \t\u3000]*([0-9０-９]+)/gu,([,digits])=>'@图片'+digits.normalize('NFKC'));
  if(!referenceIds.length){
    if(videoPromptLineMatches(prompt,/[@＠](?:图片|视频|音频)/gu,true).length)invalid('提示词不能引用未上传的图片、视频或音频');
    return {prompt,referenceIds:[]};
  }
  const token=/[@＠]图片\s*([0-9０-９]+)/gu, lines=prompt.split('\n');
  const {start:declarations,end}=frameReferenceDeclarationRange(lines);
  if(declarations>=0&&end<0)invalid('素材绑定后缺少创作正文，请保留实际镜头中的图片引用');
  const body=declarations<0?prompt:[...lines.slice(0,declarations),...lines.slice(end)].join('\n');
  const indices=new Set<number>();
  for(const match of videoPromptLineMatches(body,token,true)) {
    const number=Number(match[1].normalize('NFKC'));
    if(!Number.isSafeInteger(number)||number<1||number>referenceIds.length||/^[.．][0-9０-９]/.test(body.slice(match.index+match[0].length)))invalid('提示词引用了未绑定的 '+match[0]+'，请按本段素材编号修改');
    indices.add(number);
  }
  if(videoPromptLineMatches(body,/[@＠]图片(?!\s*[0-9０-９])/gu,true).length)invalid('图片引用编号不明确，请使用 @图片1 这样的本段编号');
  if(!indices.size){
    if(referenceIds.length===1&&declarations<0)return{prompt,referenceIds:[...referenceIds]};
    invalid('镜头正文没有明确引用素材，请在实际使用处保留 @图片编号；仅列在素材表中的图片不会上传');
  }
  const order=[...indices].sort((a,b)=>a-b),mapping=new Map(order.map((number,index)=>[number,index+1]));
  const retained:string[]=[];
  for(let index=0,keep=true;index<lines.length;index++){
    const line=lines[index];
    if(declarations>=0&&index>declarations&&index<end){
      const match=line.match(/^\s*[@＠]图片\s*([0-9０-９]+)\s*[:：]/u);
      if(match)keep=mapping.has(Number(match[1].normalize('NFKC')));
      if(!keep)continue;
    }
    retained.push(line);
  }
  const selectedPrompt=replaceOutsideVideoDialogue(retained.join('\n'),token,([match,digits])=>{
    const index=mapping.get(Number(digits.normalize('NFKC')));
    if(!index)invalid('素材说明还引用了未使用的 '+match+'，请删除该交叉引用或在正文中明确使用');
    return '@图片'+index;
  });
  return{prompt:selectedPrompt,referenceIds:order.map(number=>referenceIds[number-1])};
}
