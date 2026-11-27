// The four corners come from the live CSS camera so a resize or a different
// cabinet angle still brings the sheet to the mouth of the drawer.
function projectedFace(face,width,height){
  const [a,b,c,d]=Array.from(face.querySelectorAll('.corner'),p=>p.getBoundingClientRect());
  const dx1=b.x-c.x,dx2=d.x-c.x,dy1=b.y-c.y,dy2=d.y-c.y;
  const dx3=a.x-b.x+c.x-d.x,dy3=a.y-b.y+c.y-d.y;
  const det=dx1*dy2-dx2*dy1;
  const g=det?(dx3*dy2-dx2*dy3)/det:0,h=det?(dx1*dy3-dx3*dy1)/det:0;
  const m=[(b.x-a.x+g*b.x)/width,(b.y-a.y+g*b.y)/width,0,g/width,
    (d.x-a.x+h*d.x)/height,(d.y-a.y+h*d.y)/height,0,h/height,0,0,1,0,a.x,a.y,0,1];
  return 'matrix3d('+m.join(',')+')';
}
export function archivePaper(desk){
  const trigger=desk.querySelector('.document-rest');
  const face=document.createElement('span');
  face.className='archive-paper';
  face.innerHTML='<i class="corner tl"></i><i class="corner tr"></i><i class="corner br"></i><i class="corner bl"></i><span class="paper-fold"></span><span class="paper-plus" aria-hidden="true"></span><strong>新建文档</strong><span class="paper-lines" aria-hidden="true"></span>';
  trigger.append(face);
  const drawer=desk.querySelector('.lower-drawer'),leaf=document.createElement('div');
  leaf.className='filing-leaf';leaf.setAttribute('aria-hidden','true');drawer.append(leaf);
  const destination=face.cloneNode(true);leaf.append(destination);
  return async function file(quiet,animate,current){
    if(quiet)return;
    const width=face.offsetWidth,height=face.offsetHeight;
    const start=projectedFace(face,width,height);
    const moving=face.cloneNode(true);
    moving.classList.add('paper-in-flight');moving.setAttribute('aria-hidden','true');
    Object.assign(moving.style,{width:width+'px',height:height+'px',transform:start});
    document.body.append(moving);
    try{
      await Promise.all(drawer.getAnimations().map(a=>a.finished.catch(()=>{})));
      if(!current())return;
      const end=projectedFace(destination,width,height);
      await animate(moving,[{transform:start},{transform:end}],540);
      if(!current())return;
      desk.dataset.filing='insert';
      moving.remove();
      const before=getComputedStyle(leaf).transform;
      desk.dataset.filing='settled';
      await animate(leaf,[{transform:before},{transform:getComputedStyle(leaf).transform}],380);
    }finally{moving.remove()}
  };
}
