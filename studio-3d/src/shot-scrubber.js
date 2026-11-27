import {stages} from './studio-data.js';

export function shotScrubber(rows,onSelect){
  const root=document.createElement('section'),bar=document.createElement('div'),cursor=document.createElement('i'),readout=document.createElement('output');
  root.className='shot-scrubber';bar.className='scrub-bar';bar.tabIndex=0;bar.setAttribute('role','slider');
  bar.setAttribute('aria-label','按时长浏览分场镜头');bar.setAttribute('aria-valuemin','1');bar.setAttribute('aria-valuemax',String(rows.length));
  let total=0,current=0,pointer=null;const starts=[],ends=[],groups=[];
  rows.forEach((row,i)=>{
    const duration=Number(row.duration)>0?Number(row.duration):1;
    starts.push(total);total+=duration;ends.push(total);
    const previous=groups.at(-1);
    if(previous&&previous.stage===row.stage)previous.duration+=duration;
    else groups.push({stage:row.stage,duration});
  });
  for(const g of groups){
    const span=document.createElement('span');span.className='tone-'+g.stage;span.style.flexGrow=g.duration;span.textContent=stages[g.stage]||'';span.setAttribute('aria-hidden','true');bar.append(span);
  }
  bar.append(cursor);root.append(bar,readout);
  function update(index){
    current=index;
    if(pointer===null)cursor.style.left=(starts[index]+ends[index])/2/total*100+'%';
    const format=n=>Number(n.toFixed(2));
    const text=(stages[rows[index].stage]||'')+' · 镜头 '+(index+1)+' · '+format(starts[index])+'–'+format(ends[index])+' 秒';
    bar.setAttribute('aria-valuenow',String(index+1));bar.setAttribute('aria-valuetext',text);readout.textContent=text;
  }
  function seek(e){
    const bounds=bar.getBoundingClientRect(),fraction=Math.max(0,Math.min(1,(e.clientX-bounds.left)/bounds.width)),time=fraction*total;
    cursor.style.left=fraction*100+'%';
    let low=0,high=rows.length-1;
    while(low<high){const mid=Math.floor((low+high)/2);if(time<ends[mid])high=mid;else low=mid+1}
    if(low!==current)onSelect(low);
  }
  bar.onpointerdown=e=>{if(e.button!==0||pointer!==null)return;pointer=e.pointerId;bar.focus({preventScroll:true});bar.setPointerCapture(pointer);seek(e)};
  bar.onpointermove=e=>{if(pointer===e.pointerId)seek(e)};
  bar.onpointerup=e=>{if(pointer===e.pointerId){seek(e);bar.releasePointerCapture(pointer);pointer=null;update(current)}};
  bar.onlostpointercapture=bar.onpointercancel=()=>{pointer=null;update(current)};
  bar.onkeydown=e=>{
    const next={ArrowLeft:current-1,ArrowDown:current-1,ArrowRight:current+1,ArrowUp:current+1,Home:0,End:rows.length-1}[e.key];
    if(next!==undefined){e.preventDefault();onSelect(Math.min(rows.length-1,Math.max(0,next)))}
  };
  return {root,update};
}
