import {databaseName} from './production-link.js';
export const stages=['建立','推进','变化','高潮','余韵'],defaults=[15,20,25,25,15];
export const sample='第一场　礁岸 · 晨 · 外\n角色：守塔人\n道具：漂流瓶\n清晨，守塔人蹲在礁岸，从海水里拾起一只漂流瓶。\n\n第二场　灯室 · 日 · 内\n她把瓶中的旧海图展开，指尖停在灯塔标记上。\n\n第三场　塔顶 · 昏 · 外\n暮色中，她第一次把灯光转向岸边。';
const connections=new Map();
export function openStore(){
  const name=databaseName();
  if(connections.has(name))return connections.get(name);
  const pending=new Promise((resolve,reject)=>{
    const req=indexedDB.open(name,1);
    req.onupgradeneeded=()=>req.result.createObjectStore('studio');
    req.onsuccess=()=>{req.result.onversionchange=()=>{req.result.close();connections.delete(name)};resolve(req.result)};req.onerror=()=>{connections.delete(name);reject(req.error)};
  });
  connections.set(name,pending);return pending;
}
export function stored(db,write,value,key='script'){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('studio',write?'readwrite':'readonly');
    const slot=tx.objectStore('studio'),req=write?slot.put(value,key):slot.get(key);
    tx.oncomplete=()=>resolve(req.result);tx.onabort=()=>reject(tx.error);
  });
}
export function breakdown(draft){
  const shots=[],assets=new Map(),lines=draft.body.trim().split(/\r?\n/);
  const markdown=/^#{1,6}\s+/;
  const heading=/^(?:第\s*[一二三四五六七八九十百零〇两\d]+\s*场|场景\s*[：:]|内景|外景|(?:INT|EXT)\.)/i;
  const isHeading=line=>markdown.test(line)||heading.test(line);
  const explicit=lines.some(line=>isHeading(line.trim()));
  let scene;
  function asset(type,name,note){name=name.trim();if(name)assets.set(type+'/'+name,[type+' / '+name,note])}
  for(const raw of lines){
    const line=raw.trim();
    if(!line){if(!explicit)scene=null;continue}
    if(isHeading(line)){
      const title=line.replace(markdown,'');scene=[title,''];shots.push(scene);
      const place=title.replace(heading,'').replace(/^[\s：:.、-]+/,'').split(/\s*[·｜|]\s*/)[0];
      if(place)asset('场景',place,'来自场次标题');continue;
    }
    if(!scene){scene=['第 '+(shots.length+1)+' 场',''];shots.push(scene)}
    scene[1]+=(scene[1]?'\n':'')+line;
    const entry=line.match(/^(角色|人物|道具)[：:]\s*(.+)$/);
    if(entry)for(const name of entry[2].split(/[、，,；;]/))asset(entry[1]==='人物'?'角色':entry[1],name,'来自剧本标注');
    else {const dialogue=line.match(/^([\p{L}][\p{L}\d·]{0,9})[：:]\s*.+/u);if(dialogue)asset('角色',dialogue[1],'来自对白署名')}
  }
  for(const ref of draft.refs)asset(ref.kind,ref.name,ref.note||'剧本参考图');
  return {shots,assets:[...assets.values()]};
}
