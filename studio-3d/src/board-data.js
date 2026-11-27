import {breakdown,stages} from './studio-data.js';

export const signature=source=>JSON.stringify([source.duration,source.density,source.weights]);
export const sameSource=(v,source)=>v.body===source.body&&v.signature===signature(source);

export function chosenBreakdown(book,source){
  const versions=book?.versions||[];
  const chosen=versions.find(row=>row.id===book?.adopted);
  if(chosen&&(sameSource(chosen,source)||book.selectionBasis===JSON.stringify([source.body,signature(source)])))return chosen;
  return versions.slice().reverse().find(row=>sameSource(row,source));
}

export function selectLocalBreakdown(db,id){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('studio','readwrite'),store=tx.objectStore('studio');
    const history=store.get('breakdown-versions'),script=store.get('script');
    script.onsuccess=()=>{
      const book=history.result,source=script.result;
      if(!source||!book?.versions.some(v=>v.id===id)){tx.abort();return}
      book.adopted=id;book.selectionBasis=JSON.stringify([source.body,signature(source)]);
      store.put(book,'breakdown-versions');
    };
    tx.oncomplete=()=>resolve(history.result);
    tx.onabort=()=>reject(tx.error||Error('分场版本已变化，请重新打开。'));
  });
}

// Largest remainders keep both the number of shots and their time budgets exact.
function allocate(total,weights,minimum=0){
  const available=total-weights.length*minimum,sum=weights.reduce((a,b)=>a+b,0);
  const shares=weights.map(weight=>available*weight/sum),parts=shares.map(n=>minimum+Math.floor(n));
  const order=shares.map((n,i)=>[n-Math.floor(n),i]).sort((a,b)=>b[0]-a[0]||a[1]-b[1]);
  const left=total-parts.reduce((a,b)=>a+b,0);
  for(let i=0;i<left;i++)parts[order[i][1]]++;
  return parts;
}
function buildShots(source,params){
  const scenes=source.result?.shots??breakdown(source).shots;
  const rows=[];
  for(const [scene,body] of scenes){
    const lines=body.split(/\n+/).filter(t=>t.trim()&&!/^(角色|人物|道具)[：:]/.test(t));
    const chunks=params.density==='舒缓'?[lines.join('\n')]:
      params.density==='紧凑'?lines.flatMap(line=>line.match(/[^。！？!?]+[。！？!?]*|[。！？!?]+/g)||[line]):lines;
    for(const text of (chunks.length?chunks:['']))rows.push({
      scene,source:text,action:text,camera:'',sound:'',dialogue:text.split('\n').filter(t=>/^[^：:\s]{1,12}[：:]/.test(t)).join('\n')
    });
  }
  const duration=params.duration??Math.max(1,rows.length*(params.density==='舒缓'?8:params.density==='紧凑'?4:6));
  if(!rows.length)return rows;
  const active=stages.map((_,i)=>i).filter(i=>params.weights[i]>0);
  const used=rows.length>=active.length?active:rows.map((_,i)=>
    active[Math.round(i*(active.length-1)/Math.max(1,rows.length-1))]);
  const weights=used.map(i=>params.weights[i]),counts=allocate(rows.length,weights,1);
  const scale=duration>=rows.length?1:10**Math.ceil(Math.log10(rows.length/duration));
  const available=duration*scale-rows.length;
  const budgets=allocate(Math.max(0,available),weights);
  let start=0;
  used.forEach((stage,i)=>{
    const members=rows.slice(start,start+counts[i]),sizes=members.map(r=>Math.max(1,[...r.source].length));
    const times=allocate(budgets[i]+counts[i],sizes,1);
    members.forEach((row,j)=>{row.stage=stage;row.duration=times[j]/scale});
    start+=counts[i];
  });
  return rows;
}

export function snapshot(source,number){
  const params={duration:source.duration,density:source.density,weights:[...source.weights]};
  return {id:crypto.randomUUID(),number,body:source.body,signature:signature(source),params,
    createdAt:Date.now(),rows:buildShots(source,params)};
}

// The manuscript and its new result commit together, including simultaneous saves in other tabs.
export function saveGenerated(db,source){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('studio','readwrite'),store=tx.objectStore('studio');
    const history=store.get('breakdown-versions'),prior=store.get('script');let saved;
    prior.onsuccess=()=>{
      try{
        const book=history.result||{versions:[],next:1};
        if(prior.result?.result&&!book.versions.some(v=>sameSource(v,prior.result))){
          book.versions.push(snapshot(prior.result,book.next++));
        }
        const result=snapshot(source,book.next++);book.versions.push(result);book.adopted=result.id;
        store.put(book,'breakdown-versions');store.put(source,'script');saved={current:result,book,source};
      }catch{tx.abort()}
    };
    tx.oncomplete=()=>resolve(saved);tx.onabort=()=>reject(tx.error||Error('分场版本未能保存'));
  });
}
