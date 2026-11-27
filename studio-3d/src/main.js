import {confirmAction} from './pixel-confirm.js';
import {installButtonFeedback} from '../../src/renderer/app/button-feedback';
import {closePage} from './page-close.js';
import {nativeMode,activeProjectId,bindProject} from './production-link.js';
import {projectArchive} from './project-archive.js';
import {unlockedLevel} from './floor-progress.js';
import {openStore,stored,defaults} from './studio-data.js';
import {mountTaskIndicator,hasRunningJobs} from './task-indicator.js';
import * as T from 'three';
import {projectMenu} from './project-menu.js';
import {editWindow} from './edit-window.js';
import {videoWindow} from './video-window.js';
import {promptWindow} from './prompt-window.js';
import {assetWindow} from './asset-window.js';
import {boardWindow} from './board-window.js';
import {scriptWindow} from './script-window.js';
import {animateStation} from './performance.js';
import {floorLift,destinationAcrossStair} from './wayfinding.js';
import {createCameraRig} from './camera.js';
import {pixelRenderer,preparePixelMaterials} from './pixel-renderer.js';
import {model,stations3} from './model.js';
import {directorSprite} from './director-sprite.js';
import {stations} from './stations.js';
import {route} from './path.js';
import {floors, entrance, heightAt, sector} from './layout.js';
window.inkConfirm=confirmAction;
installButtonFeedback();
document.documentElement.classList.toggle('native-window',nativeMode&&/Mac/i.test(navigator.platform));
const $=s=>document.querySelector(s),canvas=$('canvas'),panel=$('#page'),container=$('#scene');
function start(initialLevel){
 let accessible=initialLevel;
 const renderer=new T.WebGLRenderer({canvas,antialias:true,preserveDrawingBuffer:true,alpha:false,powerPreference:'low-power'});renderer.setClearColor(0x000000);
 const pixels=pixelRenderer(renderer);
 const scene=new T.Scene(),cam=new T.OrthographicCamera(-10,10,6,-6,.1,100),ray=new T.Raycaster();
 const room=model(scene);let width=0,height=0,dpr=0,measureViewport=true,frame=null,last=0,dirtyCam=true,pos=entrance.slice(),queue=[],dest=null,at=null,stage=null,action=null,drag=null;
 const director=directorSprite(scene,room.actor);room.targets.push(director.mesh);
 const systemMotion=matchMedia('(prefers-reduced-motion: reduce)');
 let quiet=false;try{quiet=localStorage.getItem('quiet-studio')==='true'}catch{}
 document.documentElement.dataset.quiet=String(quiet);
 const pref={get matches(){return quiet||systemMotion.matches}};
 const rig=createCameraRig(cam,container.clientWidth/Math.max(1,container.clientHeight),pref);
 const stageLabel=$('#current-stage');
 const tags=new Map(stations.map(s=>[s.id,room.tagPosition(s.id)]));
 const stationCue=document.createElement('p');stationCue.className='station-cue';stationCue.hidden=true;
 stationCue.setAttribute('role','status');container.append(stationCue);
 const pendingUnlocks=new Set();
 let cueTimer;
 function clearCue(){clearTimeout(cueTimer);stationCue.hidden=true;for(const button of lift.querySelectorAll('[data-newly-opened]'))delete button.dataset.newlyOpened}
 function announceStation(message,opened=[]){
   clearCue();
   for(const button of lift.querySelectorAll('[data-station]'))if(opened.includes(button.dataset.station))button.dataset.newlyOpened='';
   stationCue.textContent=message;stationCue.hidden=false;cueTimer=setTimeout(clearCue,2400);
 }
 function showUnlocks(){
   if(!pendingUnlocks.size||atHome()||document.querySelector('dialog[open]'))return;
   const opened=[...pendingUnlocks];pendingUnlocks.clear();
   announceStation(stations.filter(s=>opened.includes(s.id)).map(s=>s.title).join('、')+'已开启',opened);
 }
 let remaining=0, travelSpeed=4.5;
 const lift=$('#lift'),updateLift=floorLift(lift,id=>go(id));
 let inspectPending=false,openingFrame=false,storedScript=null,poseTime=0;
 let pinX=NaN,pinY=NaN,pinStation=null;
 const toolsAt={
   script:{action:'typewriter',label:'打开打字机',height:1.68,z:.25},
   shots:{action:'scene-board',label:'打开场次板',height:1.85,z:.18},
   assets:{action:'asset-cabinet',label:'打开资产柜',height:1.84,z:.22},
   prompts:{action:'storyboard-rack',label:'选择制作方案',height:1.80,z:.16},
   video:{action:'movie-camera',label:'打开摄影机',x:-1.23,height:1.82,z:.43},
   edit:{action:'editing-screen',label:'打开剪辑屏幕',x:-.08,height:1.89,z:-.13}
 };
 const objectButton=document.createElement('button');
 objectButton.className='pin machine';objectButton.hidden=true;
 objectButton.onclick=()=>{if(toolsAt[at])interact(toolsAt[at].action)};$('#labels').append(objectButton);
 function leaveEditor(id){
   if(at===id&&rig.id===id){
     inspectPending=false;
     rig.travel(id);invalidate();requestAnimationFrame(()=>{if(at===id&&!objectButton.hidden)objectButton.focus({preventScroll:true})});
   }
 }
 const editors={
   script:scriptWindow(()=>leaveEditor('script'),draft=>{storedScript=structuredClone(draft);if(stage)showPage(stage)}),
   shots:boardWindow(()=>leaveEditor('shots')),
   assets:assetWindow(()=>leaveEditor('assets')),
   prompts:promptWindow(()=>leaveEditor('prompts'),id=>go(id,null,toolsAt[id].action)),
   video:videoWindow(()=>leaveEditor('video')),
   edit:editWindow(()=>leaveEditor('edit'))
 };
 const editorVisible=()=>Object.values(editors).some(editor=>editor.visible);

 let orbitTimer=null;
 const ring=new T.Mesh(new T.RingGeometry(.17,.195,26),new T.MeshBasicMaterial({color:0xdd7869,side:T.DoubleSide}));ring.rotation.x=-Math.PI/2;ring.position.y=.024;scene.add(ring);ring.visible=false;
 preparePixelMaterials(scene);
 const anchors={};
 let ticks=0, fullRedraw=true, previousBounds=null, travelAngle=0, gait=0;
 const floorNames=['一层','二层','三层','四层','五层'];
 const projection=new T.Vector3();
 // Retain the color buffer and repaint just the actor's old and new extent while walking.
 // This draws the real scene depth inside that rectangle, preserving furniture occlusion.
 function actorBounds(){
   const center=projection.copy(room.actor.position);
   center.y+=.66;center.project(cam);
   const scale=height/(cam.top-cam.bottom);
   if(director.mesh.visible){
     center.copy(director.mesh.position).project(cam);
     const x=(center.x+1)*width/2,y=(center.y+1)*height/2,w=director.mesh.scale.x*scale/2;
     return [Math.floor(x-w)-4,Math.floor(y)-4,Math.ceil(x+w)+4,Math.ceil(y+director.mesh.scale.y*scale)+4];
   }
   const x=(center.x+1)*width/2, y=(center.y+1)*height/2;
   return [Math.floor(x-scale*.55)-3,Math.floor(y-scale*.91)-3,
           Math.ceil(x+scale*.55)+3,Math.ceil(y+scale*.91)+3];
 }
 function paint(full){
   const rect=actorBounds();let clip=null;
   if(!full && previousBounds){
     const x=Math.max(0,Math.min(previousBounds[0],rect[0]));
     const y=Math.max(0,Math.min(previousBounds[1],rect[1]));
     const right=Math.min(width,Math.max(previousBounds[2],rect[2]));
     const top=Math.min(height,Math.max(previousBounds[3],rect[3]));
     if(right<=x||top<=y){previousBounds=rect;return}
     clip=[x,y,right,top];
   }
   pixels.paint(scene,cam,clip);
   previousBounds=rect;
 }
 function queueFrame(){
   if(orbitTimer!==null){clearTimeout(orbitTimer);orbitTimer=null}
   if(!document.hidden&&!atHome()&&!document.body.classList.contains('in-workspace')&&frame===null)frame=requestAnimationFrame(render);
 }
 function positionActor(){const height=heightAt(pos);room.actor.position.set(pos[0],height+.005,pos[1]);updateLift(height,pos)}
 function camUpdate(){
 if(measureViewport||dpr!==window.devicePixelRatio){
   const nextWidth=container.clientWidth,nextHeight=container.clientHeight;
   if(!nextWidth||!nextHeight)return;
   if(nextWidth!==width||nextHeight!==height||dpr!==window.devicePixelRatio){
     width=nextWidth;height=nextHeight;dpr=window.devicePixelRatio;pixels.resize(width,height);
     room.setRasterScale(pixels.cellSize*renderer.getPixelRatio());
     rig.resize(width/height,Math.min(.42,(height-lift.offsetTop+3)/height));
   }
   measureViewport=false;
 }
 rig.apply();dirtyCam=false;
 const pixelsPerMetre=height/(cam.top-cam.bottom),detail=pixels.detailAt(pixelsPerMetre);
 room.setDetail(detail);room.arrows.setProjection(pixelsPerMetre,rig.mode==='overview');
 canvas.dataset.detail=String(detail);
 if(canvas.dataset.camera!==rig.mode)canvas.dataset.camera=rig.mode;
 if(blurred)return;
 const focused=at&&rig.id&&!queue.length?at:null;
 stageLabel.hidden=!focused;
 if(focused&&stageLabel.dataset.station!==focused){
   stageLabel.dataset.station=focused;stageLabel.querySelector('small').textContent=(stations3[focused].floor+1)+'F';stageLabel.querySelector('strong').textContent=anchors[focused].textContent;
 }
 for(const [id,point] of tags){
   const p=projection.copy(point).project(cam);
   const tag=anchors[id],hidden=id===focused||Math.abs(p.x)>1.04||Math.abs(p.y)>1.04;
   if(tag.hidden!==hidden)tag.hidden=hidden;
   if(!hidden){tag.style.left=(p.x*.5+.5)*100+'%';tag.style.top=(.5-p.y*.5)*100+'%'}
 }
 const inspecting=inspectPending||rig.mode==='detail'||editorVisible();
 const tool=toolsAt[at];
 objectButton.hidden=!tool||inspecting||!rig.id;
 if(!objectButton.hidden){
   if(objectButton.textContent!==tool.label)objectButton.textContent=tool.label;
   const s=stations3[at],p=projection.set(s.x+(tool.x??.1),s.y+tool.height,s.z+tool.z).project(cam);
   const x=Math.round((p.x*.5+.5)*width),y=Math.round((.5-p.y*.5)*height);
   if(pinStation!==at||(!objectButton.matches(':hover')&&Math.hypot(pinX-x,pinY-y)>3)){
     pinX=x;pinY=y;pinStation=at;objectButton.style.left=x+'px';objectButton.style.top=y+'px';
   }
 }
 if(inspecting&&at)anchors[at].hidden=true;

 }
 function render(t){
 frame=null;if(document.hidden||atHome()||document.body.classList.contains('in-workspace'))return;
 if(openingFrame){openingFrame=false;queueFrame();return}
 const dt=last?Math.min(.08,(t-last)/1000):1/60;last=t;
 // Keep the entrance transition, then retain the rendered backdrop while it is blurred.
 let cameraMoved=(!blurred||rig.mode==='approach')&&rig.advance(dt);
 if(queue.length){let budget=pref.matches?1e4:dt*travelSpeed;while(queue.length){const n=queue[0],dx=n[0]-pos[0],dz=n[1]-pos[1],d=Math.hypot(dx,dz,heightAt(n)-heightAt(pos));
 remaining=Math.max(0,remaining-Math.min(d,budget));
 if(d>.0001)travelAngle=Math.atan2(dx,dz);if(d<=budget){pos=n;queue.shift();budget-=d}else{pos=[pos[0]+dx*budget/d,pos[1]+dz*budget/d];break}}
 positionActor();gait+=dt*12;
 room.actor.rotation.y+=Math.atan2(Math.sin(travelAngle-room.actor.rotation.y),Math.cos(travelAngle-room.actor.rotation.y))*Math.min(1,dt*16);room.legs.forEach((leg,i)=>leg.rotation.x=queue.length?Math.sin(gait+i*Math.PI)*.44:0);room.body.position.y=queue.length?.018*Math.abs(Math.sin(gait)):0;
 if(!queue.length){remaining=0;poseTime=0;fullRedraw=true;ring.visible=false;const id=dest||Object.keys(stations3).find(k=>near(k));if(id&&near(id)){at=id;room.highlightStation(id);const s=stations3[id];room.actor.rotation.y=Math.atan2(s.x-pos[0],s.z+(id==='script'?.22:0)-pos[1]);showPage(id);if(action)interact(action)}
 else{at=null;$('#station-status').textContent='导演 · 通道'}dest=null;action=null}
 }
 if(rig.track(room.actor.position,remaining,dt))cameraMoved=true;
 if(at&&!queue.length&&!blurred){
   poseTime+=dt;animateStation(room,at,pref.matches?0:poseTime);
 }
 const deploying=room.moveStairs(dt);if(deploying)fullRedraw=true;
 const guideVisible=!blurred&&!inspectPending&&rig.mode!=='detail';
 if(room.arrows.update(t,guideVisible,pref.matches))fullRedraw=true;
 if(room.advanceSignal(dt,pref.matches))fullRedraw=true;
 if(cameraMoved||dirtyCam){camUpdate();fullRedraw=true}
 if(director.update(cam,height/(cam.top-cam.bottom),pixels.cellSize,gait,queue.length>0))fullRedraw=true;
 if(canvas.dataset.director!==(director.mesh.visible?'pixel':'model'))canvas.dataset.director=director.mesh.visible?'pixel':'model';
 paint(fullRedraw);fullRedraw=false;canvas.dataset.frame=String(++ticks);canvas.dataset.draws=String(renderer.info.render.calls);canvas.dataset.triangles=String(renderer.info.render.triangles);
 if(deploying||queue.length||dirtyCam||rig.mode==='approach'||rig.mode==='tracking'||(cameraMoved&&!blurred))queueFrame();
 else if(!blurred&&(rig.mode==='orbit'||(rig.mode==='detail'&&!pref.matches)||(at&&!pref.matches)))
   orbitTimer=setTimeout(queueFrame,Math.max(0,26-(performance.now()-t)));
 else if(guideVisible&&!pref.matches)orbitTimer=setTimeout(queueFrame,rig.mode==='overview'?Math.min(80,rig.overviewDelay):80);
 else last=0;
 }
 function near(id){const p=stations3[id].foot;return Math.hypot(pos[0]-p[0],pos[1]-p[1])<.28}
 function invalidate(){dirtyCam=true;queueFrame()}
 function select(id){for(const s of stations){anchors[s.id].classList.toggle('current',s.id===id)}}
 function closePage(){stage=null;panel.hidden=true;fullRedraw=true;queueFrame()}
 function showPage(id){const s=stations.find(v=>v.id===id);stage=id;panel.hidden=!!toolsAt[id];panel.dataset.stage=id;panel.innerHTML='<button class="back">← 收起工作页</button><div class="code">STATION 0'+(stations.indexOf(s)+1)+'　/　'+s.en+'</div><h2>'+s.title+'</h2><p>'+s.sub+'</p>'+'<p class="code">《灯塔来信》　/　示例工作页</p>'+s.rows.map(([a,b])=>'<article><h3>'+a+'</h3><p>'+b+'</p></article>').join('');if(storedScript&&['script','shots','assets'].includes(id)){
   const rows=id==='script'?[['正文',storedScript.body],['创作参数',storedScript.duration+' 秒 · '+storedScript.density]]:storedScript.result?.[id];
   if(rows){
     panel.querySelectorAll('article').forEach(el=>el.remove());
     panel.querySelector('p.code').textContent=id==='script'?'本机保存的剧本':'本机剧本 · 拆分预览';
     for(const [title,body] of rows){const a=document.createElement('article'),h=document.createElement('h3'),p=document.createElement('p');h.textContent=title;p.textContent=body;a.append(h,p);panel.append(a)}
     if(!rows.length)panel.append(document.createTextNode('剧本中尚无已标注的资产。'));
   }
 }
 panel.scrollTop=0;panel.querySelector('.back').onclick=()=>{closePage();invalidate();$('#home-menu').focus({preventScroll:true})};
 if(rig.id!==id && dest===null)rig.travel(id);
 select(id);$('#station-status').textContent=floorNames[stations3[id].floor]+' · '+s.title;invalidate()}
 function interact(action){
   const id=at,tool=toolsAt[id];
   if(!tool||action!==tool.action||editorVisible())return;
   const bounds=objectButton.getBoundingClientRect(),x=bounds.width?bounds.left+bounds.width/2:width/2,y=bounds.height?bounds.top+bounds.height/2:height/2;
   inspectPending=true;openingFrame=true;fullRedraw=true;
   rig.inspect(id);invalidate();
   editors[id].open(()=>!atHome()&&at===id,x,y).catch(showError);
 }
 const unlockRequirements={
   shots:'请先在剧本工位生成分场。',
   assets:'请先在剧本工位保存正文；资产可以独立准备。',
   prompts:'请先在分场工位采用当前剧本的分场。',
   video:'请先在方案选择工位生成制作方案。',
   edit:'每个片段都有可用视频后，即可进入剪辑。',
 };
 function destination(id,point){
   const end=id?stations3[id]?.foot:point;
   if(!end)return;
   const zone=sector(end),level=id?stations3[id].floor:zone?.floor?.id??zone?.stair?.to.id;
   if(level===undefined||level>accessible)return id?{error:unlockRequirements[id]}:undefined;
   const path=route(pos,end);
   return path?{end,path}:{error:'这条路被挡住了，请换个位置再试。'};
 }
 function go(id,point,act=null,trip=destination(id,point)){
 if(atHome()||!trip)return;
 if(trip.error){announceStation(trip.error);return}
 const {end,path:r}=trip;
 let previous=pos;remaining=0;
 for(const point of r){
   remaining+=Math.hypot(point[0]-previous[0],point[1]-previous[1],heightAt(point)-heightAt(previous));
   previous=point;
 }
 travelSpeed=Math.min(8.4,4.5+Math.max(0,remaining-4)*.25);
 inspectPending=false;room.highlightStation(null);animateStation(room,null,0);
 closePage();if(id)rig.guide(id,remaining);else rig.followActor(room.actor.position,remaining);invalidate();at=null;select(id);dest=id;queue=r;action=act;ring.visible=true;ring.position.set(end[0],heightAt(end)+.024,end[1]);$('#station-status').textContent='导演 · '+(id?'前往'+stations.find(s=>s.id===id).title:'行走中');queueFrame()}
 window.addEventListener('studio:visit',event=>{
   const id=event.detail;if(!Object.hasOwn(toolsAt,id))return;
   if(atHome()&&activeProjectId())enterProject(activeProjectId()).then(()=>go(id,null,toolsAt[id].action)).catch(showError);
   else go(id,null,toolsAt[id].action);
 });
 window.addEventListener('studio:station-link',event=>{
   event.preventDefault();
   const {id,before,notify=announceStation,task,resolve}=event.detail,token=epoch;
   async function visit(){
     if(!Object.hasOwn(toolsAt,id)||atHome())return false;
     if(stations3[id].floor>accessible&&!await refreshLevel()){
       if(token===epoch&&!atHome())notify('暂时无法核对工位状态，请重试。');
       return false;
     }
     if(token!==epoch||atHome())return false;
     const trip=destination(id);
     if(!trip||trip.error){notify(trip?.error||'当前无法前往该工位。');return false}
     if(before&&await before()===false)return false;
     if(token!==epoch||atHome())return false;
     if(task)window.dispatchEvent(new CustomEvent('studio:task-view',{detail:task}));
     go(id,null,toolsAt[id].action,trip);return true;
   }
   visit().then(resolve,error=>{notify(error.message||'当前无法前往该工位。');resolve(false)});
 });
 function stop(){inspectPending=false;rig.travel(null);invalidate();if(queue.length){fullRedraw=true;queue=[];dest=action=at=null;room.body.position.y=0;room.legs.forEach(l=>l.rotation.x=0);ring.visible=false;select(null);$('#station-status').textContent='导演 · 已停步';queueFrame()}else if(stage)closePage()}
 for(const s of stations){const a=document.createElement('button');a.className='pin';a.textContent=s.title;a.dataset.pin=s.id;a.title='前往'+s.title;a.setAttribute('aria-label','图中工位：'+s.title);a.onclick=()=>go(s.id);$('#labels').append(a);anchors[s.id]=a}
 function hit(e){const b=canvas.getBoundingClientRect();ray.setFromCamera({x:(e.clientX-b.left)/b.width*2-1,y:1-(e.clientY-b.top)/b.height*2},cam);
 const visible=room.targets.filter(o=>{for(let p=o;p;p=p.parent)if(!p.visible)return false;return true});
 const h=ray.intersectObjects(visible,false)[0];
 if(h?.object.userData.actor){
   if(dest&&queue.length)rig.guide(dest,remaining);
   else rig.followActor(room.actor.position,remaining);
   inspectPending=false;invalidate();return
 }
 const pair=h?.object.userData.ids?.[h.instanceId];
 if(pair?.[0]?.startsWith('stair:')){
   const id=destinationAcrossStair(Number(pair[0].slice(6)),pos,[h.point.x,h.point.z]);
   if(id)go(id);return;
 }
 if(pair?.[0]){if(pair[0]===at&&pair[1]===toolsAt[at]?.action)interact(pair[1]);else go(pair[0],null,pair[1]);return}
 if(h){const p=[h.point.x,h.point.z];if(sector(p) && Math.abs(h.point.y-heightAt(p))<.24)go(null,p)}}
 canvas.onpointerdown=e=>{
   if(e.button!==0)return;
   drag={x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,moved:false};
   canvas.setPointerCapture(e.pointerId);
 };
 canvas.onpointermove=e=>{
   if(!drag)return;
   if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>4)drag.moved=true;
   if(drag.moved){
     inspectPending=false;rig.rotate((drag.lastX-e.clientX)*.007,(e.clientY-drag.lastY)*.006);
     drag.lastX=e.clientX;drag.lastY=e.clientY;invalidate();
   }
 };
 canvas.onpointerup=e=>{if(!drag)return;const click=!drag.moved;drag=null;if(click)hit(e)};
 canvas.onpointercancel=()=>drag=null;
 canvas.addEventListener('wheel',e=>{
   e.preventDefault();inspectPending=false;const rect=canvas.getBoundingClientRect();
   rig.zoom(Math.exp(e.deltaY*.0015),(e.clientX-rect.left)/rect.width-.5,.5-(e.clientY-rect.top)/rect.height);
   invalidate();
 },{passive:false});
 function motion(value){quiet=value;document.documentElement.dataset.quiet=String(value);if(at&&rig.mode==='paused'&&!pref.matches)rig.travel(at);invalidate()}
 function setLevel(level,animate){
   const previous=accessible;
   const location=sector(pos);
   if(level<accessible&&((location?.floor?.id??location?.stair?.to.id??0)>level||(dest&&stations3[dest].floor>level)))resetRoom();
   accessible=level;room.setLevel(level,animate&&!pref.matches);canvas.dataset.openFloor=String(level+1);
   for(const s of stations){
     const floor=stations3[s.id].floor,locked=floor>level;
     if(locked)pendingUnlocks.delete(s.id);
     else if(animate&&floor>previous)pendingUnlocks.add(s.id);
     const targets=[anchors[s.id],...document.querySelectorAll('#lift [data-station="'+s.id+'"],#project-nav [data-station="'+s.id+'"]')];
     for(const button of targets){button.disabled=locked;button.title=locked?(unlockRequirements[s.id]||'尚未开启 · '+s.title):'前往'+s.title}
     for(const path of lift.querySelectorAll('[data-route="'+s.id+'"]'))path.toggleAttribute('data-locked',locked);
   }
   showUnlocks();
   fullRedraw=true;invalidate();
 }
 function resetRoom(){
   pendingUnlocks.clear();clearCue();
   stop();at=dest=action=null;pos=entrance.slice();queue=[];room.highlightStation(null);
   animateStation(room,null,0);select(null);positionActor();ring.visible=false;rig.travel(null);storedScript=null;fullRedraw=true;last=0;invalidate();
 }
 systemMotion.addEventListener('change',invalidate);
 window.addEventListener('keydown',e=>{if(atHome()||document.body.classList.contains('in-workspace')||editorVisible()||workspaceMenu.visible||e.target.closest?.('input,select,textarea,[contenteditable=true]')||e.altKey||e.ctrlKey||e.metaKey||e.repeat)return;if(e.key==='Escape')stop();if(/^[1-6]$/.test(e.key))go(stations[+e.key-1].id)});
 let blurred=false;
 const modalObserver=new MutationObserver(changes=>{
   if(!changes.some(({target})=>target.matches('dialog,#studio-task-dock')))return;
   const open=!!document.querySelector('dialog[open],#studio-task-dock[data-inspector-open]');
   if(open!==blurred){blurred=open;invalidate()}
   if(!open)showUnlocks();
 });
 modalObserver.observe(document.body,{subtree:true,attributes:true,attributeFilter:['open','data-inspector-open']});
 document.addEventListener('visibilitychange',()=>{if(document.hidden){if(frame!==null)cancelAnimationFrame(frame);frame=null;clearTimeout(orbitTimer);orbitTimer=null;last=0}else invalidate()});
 function viewportChanged(){measureViewport=true;invalidate()}
 new ResizeObserver(viewportChanged).observe(container);window.addEventListener('resize',viewportChanged);
 canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();if(frame!==null)cancelAnimationFrame(frame);frame=null;$('#fallback').hidden=false});canvas.addEventListener('webglcontextrestored',()=>{$('#fallback').hidden=true;invalidate()});setLevel(initialLevel,false);positionActor();queueFrame();
 return {go,stop,resetRoom,setLevel,motion,invalidate};
}
const atHome=()=>document.body.classList.contains('at-archive');
let controls,epoch=0,refreshId=0;
const archive=projectArchive($('#archive'),enterProject);
const workspaceMenu=projectMenu(()=>showHome(),()=>localStorage.getItem('quiet-studio')==='true',value=>{
 localStorage.setItem('quiet-studio',String(value));controls?.motion(value);archive.motion(value);
},id=>atHome()?archive.select(id):showHome(true,id),async(id,stage,focus)=>{
  await enterProject(id);
  const station=focus?.kind==='breakdown'?'shots':focus?.kind==='frame-prompt'?'prompts':focus?.kind==='script'?'script':['script','assets','prompts','video','edit'][stage];
  if(station){
    window.dispatchEvent(new CustomEvent('studio:task-view',{detail:{station,projectId:id,targetId:focus?.id,id:focus?.taskId}}));
    window.dispatchEvent(new CustomEvent('studio:visit',{detail:station}));
  }
});
function showError(e){const status=$('.archive-status');status.textContent=e.message||String(e)}
async function closeWindows(){
 for(const dialog of [...document.querySelectorAll('dialog[open]')].reverse()){
   if(!await closePage(dialog))return false;
 }
 return true;
}
if(nativeMode)window.saveProductionWindow=async()=>{
 const workspace=document.querySelector('#ink-workspace');
 if(workspace){
   try{if(!await workspace.saveWorkspacePages())return 'wait'}
   catch(error){
     let status=workspace.querySelector('.window-save-error');
     if(!status){status=document.createElement('p');status.className='window-save-error';status.setAttribute('role','alert');workspace.append(status)}
     status.textContent=error.message||'暂时无法保存，请重试。';return 'wait';
   }
 }
 if(!await closeWindows())return 'wait';
 return hasRunningJobs()?'working':'saved';
};
async function showHome(push=true,preferredProject){
 if(!await closeWindows())return false;
 const token=++epoch;controls?.stop();document.body.classList.add('at-archive');document.title='项目菜单';$('#window-project').textContent='项目档案';
 if(push&&location.hash!=='#projects')history.pushState(null,'','#projects');
 const loaded=archive.show(preferredProject||activeProjectId()||sessionStorage.getItem('ink-production-project'));
 const current=()=>token===epoch&&atHome();
 if(preferredProject&&await loaded&&current())await archive.select(preferredProject,{unfold:true,current});
 return true;
}
async function enterProject(id,push=true){
 const token=++epoch,previous=activeProjectId(),project=await bindProject(id,()=>token===epoch);
 if(token!==epoch)return;
 if(!nativeMode&&id!=='legacy'){
   const db=await openStore();if(!await stored(db,false))await stored(db,true,{body:'',duration:90,density:'均衡',weights:[...defaults],refs:[],result:null});
 }
 const level=await unlockedLevel(project);if(token!==epoch)return;
 document.body.classList.remove('at-archive');document.title=project.title+' · 制片楼';$('#window-project').textContent=project.title;
 if(!controls){controls=start(level);mountTaskIndicator()}
 else{if(previous!==id)controls.resetRoom();controls.setLevel(level,false)}
 if(push&&location.hash!=='#studio/'+id)history.pushState(null,'','#studio/'+encodeURIComponent(id));
}
async function routeLocation(){
 if(location.hash.startsWith('#studio/')){
   if(!await closeWindows())return;
   enterProject(decodeURIComponent(location.hash.slice(8)),false).catch(e=>{showHome(false);showError(e)});
 }else if(!await showHome(false)&&activeProjectId())history.replaceState(null,'','#studio/'+encodeURIComponent(activeProjectId()));
}
async function refreshLevel(){
 if(atHome()||!controls)return false;
 const current=epoch,token=++refreshId;
 try{
   const level=await unlockedLevel();if(current!==epoch||atHome())return false;
   if(token===refreshId)controls.setLevel(level,true);
   return true;
 }catch(e){console.warn('楼层进度暂未更新',e.message);return false}
}
document.addEventListener('close',e=>{if(e.target.matches?.('.script-window'))refreshLevel()},true);
window.addEventListener('studio:progress',refreshLevel);
window.addEventListener('studio:generation-completed',event=>{if(event.detail?.projectId===activeProjectId())refreshLevel()});
window.addEventListener('studio:workspace-return',()=>{controls?.invalidate();if(!atHome())refreshLevel()});
window.addEventListener('hashchange',routeLocation);routeLocation();
