// Sample the physical slot and the bin rim after the selected drawer opens.
const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
function center(rect){return {x:rect.left+rect.width/2,y:rect.top+rect.height/2}}
export async function transferPaper(file,rim,restore){
  const drawer=file.closest('.rack-drawer');
  drawer.classList.add('transferring');
  const page=document.createElement('i');
  page.className='transfer-page';
  file.append(page);
  const paper=document.createElement('div');
  paper.className='paper-transfer';paper.setAttribute('aria-hidden','true');
  paper.innerHTML='<i class="transfer-sheet"></i><i class="transfer-ball"></i>';
  let flight;
  try{
    await frame();
    await Promise.all(drawer.getAnimations().map(a=>a.finished.catch(()=>{})));
    if(!file.isConnected||!rim.checkVisibility())return;
    const slot=page.getBoundingClientRect(),bin=center(rim.getBoundingClientRect());
    const start=center(slot),width=Math.min(142,Math.max(46,slot.width)),height=width*.77;
    const rise=Math.max(32,Math.min(75,width*.55));
    const lift={x:start.x+width*.16,y:Math.max(height/2+4,start.y-rise)};
    const apex={x:(bin.x+lift.x)/2,y:Math.max(22,Math.min(bin.y,lift.y)-rise)};
    Object.assign(paper.style,{width:width+'px',height:height+'px'});
    function pose(point,angle,scale,offset,opacity=1){
      return {transform:'translate('+point.x+'px,'+point.y+'px) translate(-50%,-50%) rotate('+angle+'deg) scale('+scale+')',offset,opacity};
    }
    document.body.append(paper);
    const timing={duration:1080,fill:'both',direction:restore?'reverse':'normal',easing:'ease-in-out'};
    const sheet=paper.firstElementChild,ball=paper.lastElementChild;
    sheet.animate([{transform:'scale(1)',opacity:1,offset:0},{transform:'scale(1)',opacity:1,offset:.25},
      {transform:'scale(.68,.6) skewX(-14deg)',opacity:1,offset:.37},
      {transform:'scale(.24,.28) rotate(26deg)',opacity:0,offset:.47},{opacity:0,offset:1}],timing);
    ball.animate([{opacity:0,offset:0},{opacity:0,offset:.37},{opacity:1,offset:.45},{opacity:1,offset:1}],timing);
    const end={x:bin.x,y:bin.y+5};
    flight=paper.animate([pose(start,-16,.65,0,0),pose(start,-16,.85,.08),pose(lift,-8,1,.26),pose(lift,8,1,.46),
      pose(apex,85,1,.66),pose(bin,173,.74,.92),pose(end,185,.08,1,0)],timing);
    await flight.finished.catch(()=>{});
  }finally{paper.remove();page.remove();drawer.classList.remove('transferring')}
}

// Keep the real cover visible while the destination project and WebGL room load.
// The live scene starts at the cover's dimensions, then unfolds to its final viewport.
export async function unfoldProject(sheet,enter){
  const rect=sheet.getBoundingClientRect();
  if(!rect.width||!rect.height){await enter();return}
  const shell=document.createElement('div');
  shell.className='archive-handoff';shell.inert=true;shell.setAttribute('aria-hidden','true');
  const cover=sheet.cloneNode(true);
  cover.removeAttribute('id');cover.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'));
  shell.append(cover);
  Object.assign(shell.style,{left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px'});
  document.body.classList.add('archive-unfold');document.body.append(shell);sheet.style.visibility='hidden';
  const fold=cover.animate([{transform:'rotateY(0deg)'},{transform:'rotateY(-24deg) rotateX(5deg)'}],
    {duration:310,easing:'ease-out',fill:'forwards'});
  try{
    await Promise.all([fold.finished,enter()]);
    const scene=document.getElementById('scene');
    if(document.body.classList.contains('at-archive'))return;
    await frame();
    const dest=scene.getBoundingClientRect();
    if(!dest.width||!dest.height)return;
    const x=rect.left-dest.left,y=rect.top-dest.top;
    const from='translate('+x+'px,'+y+'px) perspective(1100px) rotateY(-24deg) rotateX(5deg) scale('+rect.width/dest.width+','+rect.height/dest.height+')';
    const archive=document.getElementById('archive');
    const retreat=archive.animate([{opacity:1},{opacity:0}],{duration:470,easing:'ease-out',fill:'forwards'});
    const travel=scene.animate([{transform:from},{transform:'none'}],{duration:710,easing:'cubic-bezier(.19,.76,.23,1)'});
    const peel=shell.animate([{transform:'perspective(1100px) rotateY(0deg)',opacity:1},
      {transform:'perspective(1100px) rotateY(-48deg)',opacity:.94,offset:.35},
      {transform:'perspective(1100px) rotateY(-88deg)',opacity:0}],{duration:540,easing:'ease-in',fill:'forwards'});
    try{await Promise.all([travel.finished,peel.finished,retreat.finished])}finally{retreat.cancel()}
  }finally{fold.cancel();shell.remove();sheet.style.removeProperty('visibility');document.body.classList.remove('archive-unfold')}
}
