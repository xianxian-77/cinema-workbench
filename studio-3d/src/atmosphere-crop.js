const clamp=(value,max)=>Math.max(0,Math.min(max,value));

export function openAtmosphereCrop(owner,board,image,onAdd){
  const dialog=document.createElement('dialog');
  dialog.className='video-prompt-editor atmosphere-crop';dialog.setAttribute('aria-label','氛围图裁剪');
  dialog.innerHTML='<form method="dialog"><header><h3>氛围图裁剪</h3><small></small></header><div class="atmosphere-crop-toolbar" role="group" aria-label="裁剪方式"><button type="button" data-mode="grid">九格切分</button><button type="button" data-mode="free">自由框选</button><button type="button" class="atmosphere-crop-reset">重置分隔线</button></div><div class="atmosphere-crop-stage"><div class="atmosphere-crop-image"><div class="atmosphere-crop-grid"></div><div class="atmosphere-crop-box" hidden></div></div></div><footer><output aria-live="polite"></output><button value="done">完成</button><button type="button" class="generate">添加裁图</button></footer></form>';
  const surface=dialog.querySelector('.atmosphere-crop-image'),box=dialog.querySelector('.atmosphere-crop-box'),output=dialog.querySelector('output'),add=dialog.querySelector('.generate');
  const batch=document.createElement('button');batch.type='button';batch.className='generate';batch.textContent='一次裁出 9 格';
  add.after(batch);
  for(const corner of ['nw','ne','sw','se']){
    const handle=document.createElement('i');handle.dataset.corner=corner;box.append(handle);
  }
  dialog.querySelector('header small').textContent=board.name;
  const preview=image.cloneNode();preview.alt=board.name;preview.draggable=false;surface.prepend(preview);
  const width=image.naturalWidth,height=image.naturalHeight;
  const grid=dialog.querySelector('.atmosphere-crop-grid'),reset=dialog.querySelector('.atmosphere-crop-reset');
  const done=dialog.querySelector('[value=done]');
  const modes=Array.from(dialog.querySelectorAll('[data-mode]'));
  const thirds=length=>[Math.round(length/3),Math.round(length*2/3)];
  const lines={x:thirds(width),y:thirds(height)};
  const added=new Set();
  const tiles=[],guides=[];
  let mode=width>=3&&height>=3?'grid':'free',selected=-1,rect,gesture,saving=false;
  const cropKey=area=>`${area.left},${area.top},${area.width},${area.height}`;
  function cellRect(index){
    const x=[0,...lines.x,width],y=[0,...lines.y,height],column=index%3,row=Math.floor(index/3);
    return {left:x[column],top:y[row],width:x[column+1]-x[column],height:y[row+1]-y[row]};
  }
  function setGuide(axis,index,value){
    const values=lines[axis],limit=axis==='x'?width:height;
    const min=index===0?1:values[0]+1,max=index===0?values[1]-1:limit-1;
    values[index]=Math.max(min,Math.min(max,value));draw();
  }
  for(let index=0;index<9;index++){
    const tile=document.createElement('button');tile.type='button';tile.className='atmosphere-crop-cell';
    tile.setAttribute('aria-label',`选择第 ${index+1} 格`);
    const label=document.createElement('span');tile.append(label);
    tile.onclick=()=>{selected=index;draw();};
    tile.ondblclick=()=>add.click();
    tiles.push({tile,label});grid.append(tile);
  }
  for(const axis of ['x','y'])for(const index of [0,1]){
    const guide=document.createElement('div');guide.className='atmosphere-crop-guide';guide.dataset.axis=axis;
    guide.tabIndex=0;guide.setAttribute('role','slider');
    guide.setAttribute('aria-label',`第 ${index+1} 条${axis==='x'?'竖':'横'}分隔线`);
    guide.setAttribute('aria-orientation',axis==='x'?'horizontal':'vertical');
    guide.onpointerdown=event=>{
      if(!event.isPrimary||event.button!==0)return;
      guide.focus({preventScroll:true});guide.setPointerCapture(event.pointerId);
      const distance=lines[axis][index]-point(event)[axis];
      guide.onpointermove=move=>{if(move.pointerId===event.pointerId)setGuide(axis,index,point(move)[axis]+distance);};
    };
    guide.onlostpointercapture=()=>{guide.onpointermove=null;};
    guide.onkeydown=event=>{
      const direction=axis==='x'?{ArrowLeft:-1,ArrowRight:1}:{ArrowUp:-1,ArrowDown:1};
      if(!Object.hasOwn(direction,event.key))return;
      event.preventDefault();setGuide(axis,index,lines[axis][index]+direction[event.key]*(event.shiftKey?10:1));
    };
    guides.push({guide,axis,index});grid.append(guide);
  }
  for(const button of modes){
    button.disabled=button.dataset.mode==='grid'&&mode==='free';
    button.onclick=()=>{mode=button.dataset.mode;draw();};
  }
  reset.onclick=()=>{lines.x=thirds(width);lines.y=thirds(height);draw();};
  function draw(){
    const gridded=mode==='grid';
    for(const button of modes)button.setAttribute('aria-pressed',String(button.dataset.mode===mode));
    grid.hidden=!gridded;reset.hidden=!gridded;batch.hidden=!gridded;
    add.classList.toggle('generate',!gridded);
    box.hidden=gridded||!rect?.width||!rect?.height;
    if(!box.hidden){
      box.style.left=rect.left/width*100+'%';box.style.width=rect.width/width*100+'%';
      box.style.top=rect.top/height*100+'%';box.style.height=rect.height/height*100+'%';
    }
    if(gridded){
      for(const [index,{tile,label}] of tiles.entries()){
        const area=cellRect(index),exists=added.has(cropKey(area));
        tile.style.left=area.left/width*100+'%';tile.style.width=area.width/width*100+'%';
        tile.style.top=area.top/height*100+'%';tile.style.height=area.height/height*100+'%';
        tile.setAttribute('aria-pressed',String(index===selected));
        label.textContent=`${String(index+1).padStart(2,'0')}${exists?' ✓':''}`;
      }
      for(const {guide,axis,index} of guides){
        const values=lines[axis],length=axis==='x'?width:height;
        guide.style.setProperty('--guide-position',values[index]/length*100+'%');
        guide.setAttribute('aria-valuemin',String(index===0?1:values[0]+1));
        guide.setAttribute('aria-valuemax',String(index===0?values[1]-1:length-1));
        guide.setAttribute('aria-valuenow',String(values[index]));
      }
    }
    const area=gridded?(selected<0?null:cellRect(selected)):rect;
    const size=`原图 ${width} × ${height}`;
    output.textContent=area?.width&&area?.height?`${size} · 裁图 ${area.width} × ${area.height}`:size;
    add.disabled=saving||!area?.width||!area?.height||area.width===width&&area.height===height||added.has(cropKey(area));
    batch.disabled=done.disabled=saving;
  }
  function point(event){
    const bounds=surface.getBoundingClientRect();
    return {x:Math.round(clamp((event.clientX-bounds.left)/bounds.width*width,width)),y:Math.round(clamp((event.clientY-bounds.top)/bounds.height*height,height))};
  }
  surface.onpointerdown=event=>{
    if(mode!=='free'||!event.isPrimary||event.button!==0)return;
    const start=point(event),corner=event.target.dataset.corner;
    gesture={id:event.pointerId,start,move:event.target===box,corner,initial:rect};
    surface.setPointerCapture(event.pointerId);
    if(!gesture.move&&!corner){rect={left:start.x,top:start.y,width:0,height:0};draw();}
  };
  surface.onpointermove=event=>{
    if(gesture?.id!==event.pointerId)return;
    const end=point(event),{start,move,corner,initial}=gesture;
    if(corner){
      const east=corner.endsWith('e'),south=corner.startsWith('s');
      const left=east?initial.left:Math.min(end.x,initial.left+initial.width-1);
      const top=south?initial.top:Math.min(end.y,initial.top+initial.height-1);
      const right=east?Math.max(end.x,left+1):initial.left+initial.width;
      const bottom=south?Math.max(end.y,top+1):initial.top+initial.height;
      rect={left,top,width:right-left,height:bottom-top};draw();return;
    }
    rect=move?{...initial,left:clamp(initial.left+end.x-start.x,width-initial.width),top:clamp(initial.top+end.y-start.y,height-initial.height)}
      :{left:Math.min(start.x,end.x),top:Math.min(start.y,end.y),width:Math.abs(end.x-start.x),height:Math.abs(end.y-start.y)};
    draw();
  };
  surface.onpointerup=event=>{surface.onpointermove(event);gesture=undefined;};
  surface.onpointercancel=()=>{if(gesture)rect=gesture.initial;gesture=undefined;draw();};
  async function addCrops(areas,close=false){
    if(saving)return;
    saving=true;draw();
    let saved=false;
    try{saved=await onAdd(areas.map(area=>({assetId:board.assetId,revisionId:board.revisionId,rect:area})));}catch{}
    saving=false;
    if(saved)for(const area of areas)added.add(cropKey(area));
    draw();
    if(!saved)output.textContent='无法在本机保存裁图库';
    else if(close&&dialog.open)dialog.close();
  }
  add.onclick=()=>addCrops([mode==='grid'?cellRect(selected):rect]);
  batch.onclick=()=>addCrops(tiles.map((_,index)=>cellRect(index)),true);
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  owner.append(dialog);dialog.showModal();draw();
}
