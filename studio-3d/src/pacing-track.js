export function pacingSeconds(total,weights){
  const seconds=weights.map(weight=>Math.floor(total*weight/100));
  const order=weights.map((weight,index)=>[total*weight%100,index]).sort((a,b)=>b[0]-a[0]||a[1]-b[1]);
  const remainder=total-seconds.reduce((a,b)=>a+b,0);
  for(let index=0;index<remainder;index++)seconds[order[index][1]]++;
  return seconds;
}

// Four shared boundaries divide one 0–100% time axis. Moving through a neighbour
// collapses that phase, and each handle stays reachable when several coincide.
export function pacingTrack(parent,names,readWeights,readDuration,onChange,label='叙事阶段节奏分配'){
  const track=document.createElement('div'),bar=document.createElement('div'),legend=document.createElement('div');
  track.className='pace-track';bar.className='pace-band';legend.className='pace-legend';
  track.setAttribute('role','group');track.setAttribute('aria-label',label);
  track.append(bar);parent.append(track,legend);
  const ends=weights=>weights.map((_,i)=>weights.slice(0,i+1).reduce((a,b)=>a+b,0));
  function setBoundary(base,index,position){
    const points=ends(base);points[index]=Math.max(0,Math.min(100,Math.round(position)));
    for(let i=index-1;i>=0;i--)points[i]=Math.min(points[i],points[i+1]);
    for(let i=index+1;i<points.length-1;i++)points[i]=Math.max(points[i],points[i-1]);
    onChange(points.map((v,i)=>v-(points[i-1]||0)));update();
  }
  let drag=null;
  const segments=[],outputs=[],handles=[];
  names.forEach((name,i)=>{
    const stage=document.createElement('span'),caption=document.createElement('span'),output=document.createElement('output');
    stage.textContent=name;stage.className='tone-'+i;segments.push(stage);bar.append(stage);
    caption.textContent=name+' ';caption.append(output);outputs.push(output);legend.append(caption);
    if(i===names.length-1)return;
    const grip=document.createElement('button');grip.type='button';grip.className='pace-grip';
    grip.setAttribute('role','slider');grip.setAttribute('aria-label',name+'与'+names[i+1]+'分界');
    grip.setAttribute('aria-valuemin','0');grip.setAttribute('aria-valuemax','100');grip.setAttribute('aria-orientation','horizontal');
    grip.innerHTML='<svg viewBox="0 0 20 22" aria-hidden="true"><path d="M2 2h16v11l-8 7-8-7zM6 7h8m-8 3h8"/></svg>';
    handles.push(grip);track.append(grip);
    function finish(restore=false){
      if(!drag||drag.index!==i)return;
      const old=drag;drag=null;
      if(grip.hasPointerCapture(old.pointer))grip.releasePointerCapture(old.pointer);
      if(restore){onChange(old.weights);update()}
    }
    grip.onpointerdown=e=>{
      if(e.button!==0||drag)return;e.preventDefault();grip.focus({preventScroll:true});
      const base=[...readWeights()];drag={index:i,pointer:e.pointerId,x:e.clientX,width:track.clientWidth,start:ends(base)[i],weights:base};
      grip.setPointerCapture(e.pointerId);
    };
    grip.onpointermove=e=>{
      if(drag?.pointer!==e.pointerId||drag.index!==i)return;
      setBoundary(drag.weights,i,drag.start+(e.clientX-drag.x)*100/drag.width);
    };
    grip.onpointerup=()=>finish();grip.onpointercancel=()=>finish(true);grip.onlostpointercapture=()=>finish();
    grip.onkeydown=e=>{
      if(e.key==='Escape'&&drag){e.preventDefault();e.stopPropagation();finish(true);return}
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
      e.preventDefault();const base=readWeights(),step=e.shiftKey?5:1;
      setBoundary(base,i,e.key==='Home'?0:e.key==='End'?100:ends(base)[i]+(e.key==='ArrowRight'?step:-step));
    };
  });
  function update(){
    const weights=readWeights(),boundaries=ends(weights),raw=readDuration();
    const total=Number.isInteger(raw)&&raw>0&&raw<=7200?raw:0;
    const seconds=pacingSeconds(total,weights);
    const width=track.clientWidth||320,occupied=[];let cumulative=0;
    weights.forEach((weight,i)=>{
      segments[i].style.width=weight+'%';segments[i].textContent=width*weight/100>46?names[i]:'';
      outputs[i].textContent=weight+'%'+(total?' · '+seconds[i]+' 秒':'');cumulative+=seconds[i];
      if(!handles[i])return;
      const current=boundaries[i],x=Math.max(13,Math.min(width-13,width*current/100));
      let row=occupied.findIndex(last=>x-last>=28);if(row<0)row=occupied.length;occupied[row]=x;
      const grip=handles[i];grip.style.left=x+'px';grip.style.top=(28+row*25)+'px';
      grip.setAttribute('aria-valuenow',String(current));grip.setAttribute('aria-valuetext',current+'%'+(total?'，'+cumulative+' 秒':''));
      grip.title=names[i]+' / '+names[i+1]+' · '+grip.getAttribute('aria-valuetext');
    });
    track.style.height=(37+occupied.length*25)+'px';
  }
  const observer=new ResizeObserver(update);observer.observe(track);update();
  return {update,dispose:()=>observer.disconnect()};
}
