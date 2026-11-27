'use strict';
(() => {
const stations=[
 {id:'script',title:'剧本',en:'SCRIPT',point:[442,706],hit:'264,564 345,468 482,453 521,488 518,558 408,704 272,655',sub:'在打字机前整理故事的开端、转折与结尾。',rows:[['开端','清晨，守塔人从海面捞起一只漂流瓶。'],['转折','瓶中是一张褪色的海图，终点正是脚下的灯塔。'],['结尾','暮色落下，她第一次把灯光转向岸边。']]},
 {id:'shots',title:'分场',en:'SCENES',point:[731,473],hit:'602,373 644,205 851,247 878,383 768,463 603,422',sub:'把故事拆成可以拍摄的场次，核对每一场的地点、时间和动作。',rows:[['礁岸 · 晨 · 外','守塔人蹲在湿滑的礁石上，趁下一次浪涌前拾起瓶子。'],['灯室 · 日 · 内','她把海图压在窗边，对齐海岸线，指尖停在灯塔标记上。'],['塔顶 · 昏 · 外','她转动灯柄；光束掠过海面，落在岸边等候的小船上。']]},
 {id:'assets',title:'资产',en:'ASSETS',point:[563,729],hit:'528,490 557,449 593,447 698,481 718,514 718,589 681,706 540,666 529,636',sub:'在资产柜核对本片反复出现的角色、场景和道具。',rows:[['角色 / 守塔人','墨绿色短外套、棕色软帽，袖口留着海水浸湿的痕迹。'],['场景 / 白色灯塔','靠近礁岸的旧灯塔，灯室面向西侧海湾。'],['道具 / 漂流瓶','淡绿色玻璃瓶，软木塞，内装折成四折的旧海图。']]},
 {id:'prompts',title:'分镜提示词',en:'BOARDS',point:[753,810],hit:'680,701 752,479 818,475 923,542 942,710 858,798 701,750',sub:'在分镜架上确定景别、镜头运动与动作落点。',rows:[['01 / 远景','固定镜头。礁岸横切画面，守塔人由左入画，浪退后露出漂流瓶。'],['02 / 特写','从瓶口缓慢移焦到展开的海图，停在褪色的红色标记。'],['03 / 全景','从塔后跟随旋转的光束平摇，直到光线照亮小船。']]},
 {id:'video',title:'视频生成',en:'SHOOT',point:[971,563],hit:'878,471 975,386 981,257 1097,202 1366,346 1399,534 1334,605 1224,594 1078,548',sub:'在摄影台核对每段视频要拍什么、使用哪些参考。',rows:[['片段 01 / 拾瓶','6 秒 · 礁岸远景 → 守塔人弯腰。参考：角色、漂流瓶。'],['片段 02 / 识图','4 秒 · 灯室特写 → 海图展开。参考：海图、灯室。'],['片段 03 / 转灯','5 秒 · 塔顶全景 → 灯光扫过小船。参考：灯塔、小船。']]},
 {id:'edit',title:'剪辑',en:'EDIT',point:[1019,853],hit:'939,687 1026,550 1167,588 1184,680 1259,704 1256,772 1098,847 955,791',sub:'在剪辑桌上安排镜头顺序，检查节奏和声音。',rows:[['00:00–00:06','拾瓶。以海浪声开场，浪退时切入人物动作。'],['00:06–00:10','识图。延续上一镜的水滴声，切至海图特写。'],['00:10–00:15','转灯。灯柄咔哒一声，光束落定后切黑。']]}
];
const points={door:[838,851],front:[680,783],left:[480,679],aisle:[509,600],window:[554,522],back:[623,473],rear:[819,495],right:[933,540],lip:[898,841]};
stations.forEach(s=>points[s.id]=s.point);
const edges=[['door','prompts'],['door','lip'],['lip','edit'],['prompts','front'],['front','assets'],['assets','left'],['left','script'],['left','aisle'],['aisle','window'],['window','back'],['back','shots'],['shots','rear'],['rear','right'],['right','video']];
const graph={};for(const [a,b] of edges){(graph[a]??=[]).push(b);(graph[b]??=[]).push(a)}
const $=s=>document.querySelector(s), svg='http://www.w3.org/2000/svg', distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const room=$('#room'),page=$('#page'),actor=$('#actor'),pose=$('#pose'),cover=$('#cover'),trail=$('#trail'),goal=$('#goal');
let at='door', pos=points[at], edge=null, frame=null, target=null, queue=[], lastTime=null, face=-1, mode='room';
function draw(){
 const scale=.84+(pos[1]-473)*.00055;
 actor.setAttribute('transform','translate('+pos.join(' ')+') scale('+scale+')');
 pose.setAttribute('transform','scale('+face+' 1)');
 cover.setAttribute('visibility',pos[1]<646?'visible':'hidden');
}
function route(start,end){
 const previous={[start]:null}, waiting=[start];
 while(waiting.length){const n=waiting.shift();if(n===end)break;for(const next of graph[n])if(!(next in previous)){previous[next]=n;waiting.push(next)}}
 const path=[];for(let n=end;n!==null;n=previous[n])path.unshift(n);return path;
}
function length(path){return path.reduce((sum,n,i)=>sum+distance(i?points[path[i-1]]:pos,points[n]),0)}
function cancel(){
 if(frame!==null)cancelAnimationFrame(frame); frame=null;lastTime=null;target=null;queue=[];actor.classList.remove('walk');
 trail.removeAttribute('d');goal.setAttribute('visibility','hidden');document.querySelectorAll('.active,.lit').forEach(el=>el.classList.remove('active','lit'));
}
function idle(){cancel();$('#where').textContent=edge?'通道中':(stations.find(s=>s.id===at)?.title||'入口');$('#hint').textContent='选择工位后出发'}
function pageAt(s,push){
 cancel();mode='page';at=s.id;edge=null;pos=points[at];draw();
 if(push)history.pushState({studio:s.id},'','#'+s.id);
 room.hidden=true;page.hidden=false;
 const n=stations.indexOf(s)+1;
 page.innerHTML='<button class="back">←　返回制片室</button><article class="sheet"><header><div class="kicker">STATION　0'+n+'　/　'+s.en+'</div><h1>'+s.title+'</h1><p>'+s.sub+'</p></header><div class="sample"><b>练习短片　/　《灯塔来信》</b><span>示例工作页</span></div><div class="items">'+s.rows.map(([title,desc],i)=>'<div class="item"><span class="num">0'+(i+1)+'</span><h3>'+title+'</h3><p>'+desc+'</p></div>').join('')+'</div></article><div class="pagefoot">导演已在「'+s.title+'」工位。返回空间，可从这里继续前往下一站。</div>';
 page.querySelector('button').onclick=back;document.title=s.title+' · 源筑映画';page.focus({preventScroll:true});window.scrollTo(0,0);
}
function roomView(){
 mode='room';page.hidden=true;room.hidden=false;document.title='源筑映画 · 制片室';draw();idle();document.querySelector('[data-id="'+at+'"]')?.focus({preventScroll:true});
}
function back(){if(history.state?.studio)history.back();else{history.replaceState(null,'',location.pathname+location.search);roomView()}}
function tick(time){
 frame=null;if(!target||document.hidden)return;
 let budget=lastTime===null?0:Math.min(50,time-lastTime)*.53;lastTime=time;
 while(queue.length){
  const next=queue[0],dest=points[next],d=distance(pos,dest);
  if(d>budget){if(d>.01&&budget>0){face=dest[0]>=pos[0]?1:-1;pos=[pos[0]+(dest[0]-pos[0])*budget/d,pos[1]+(dest[1]-pos[1])*budget/d]}break}
  pos=dest;at=next;edge=null;queue.shift();budget-=d;if(queue.length)edge=[at,queue[0]];
 }
 draw();
 if(!queue.length&&at===target.id&&distance(pos,target.point)<.01){const arrived=target;actor.classList.remove('walk');frame=requestAnimationFrame(()=>{if(target===arrived)pageAt(arrived,true)});return}
 frame=requestAnimationFrame(tick);
}
function walk(id){
 if(mode!=='room')return;const s=stations.find(x=>x.id===id);if(!s)return;
 const candidates=edge?edge.map(n=>route(n,id)):[route(at,id)];
 cancel();target=s;queue=candidates.sort((a,b)=>length(a)-length(b))[0];if(!edge&&queue[0]===at)queue.shift();
 if(!edge&&queue.length)edge=[at,queue[0]];
 if(matchMedia('(prefers-reduced-motion: reduce)').matches){pos=points[id];at=id;edge=null;queue=[];draw()}
 $('#where').textContent='正在前往 · '+s.title;$('#hint').textContent='可点选其他工位改道';
 document.querySelector('[data-id="'+id+'"]').classList.add('active');document.querySelector('[data-hit="'+id+'"]').classList.add('lit');
 goal.setAttribute('transform','translate('+s.point.join(' ')+')');goal.setAttribute('visibility','visible');
 trail.setAttribute('d','M'+[pos,...queue.map(n=>points[n])].map(p=>p.join(' ')).join(' L'));actor.classList.add('walk');frame=requestAnimationFrame(tick);
}
stations.forEach((s,i)=>{
 const p=document.createElementNS(svg,'polygon');p.setAttribute('points',s.hit);p.setAttribute('class','hot');p.dataset.hit=s.id;
 const title=document.createElementNS(svg,'title');title.textContent='前往'+s.title;p.append(title);p.onclick=()=>walk(s.id);$('#targets').append(p);
 const b=document.createElement('button');b.dataset.id=s.id;b.setAttribute('aria-label','前往'+s.title);b.innerHTML='<span class="num">0'+(i+1)+'</span><span class="node-text"><strong>'+s.title+'</strong><small>'+s.en+'</small></span>';
 b.onclick=()=>walk(s.id);$('#stations').append(b);
});
function sync(){const s=stations.find(s=>'#'+s.id===location.hash);if(s)pageAt(s,false);else roomView()}
window.addEventListener('popstate',sync);window.addEventListener('hashchange',()=>{if((mode==='page'?'#'+at:'')!==location.hash)sync()});
window.addEventListener('keydown',e=>{if(e.altKey||e.ctrlKey||e.metaKey||e.repeat)return;if(e.key==='Escape'){if(mode==='page')back();else idle()}else if(mode==='room'&&/^[1-6]$/.test(e.key))walk(stations[Number(e.key)-1].id)});
document.addEventListener('visibilitychange',()=>{if(!target)return;if(document.hidden){if(frame!==null)cancelAnimationFrame(frame);frame=null;lastTime=null}else if(frame===null)frame=requestAnimationFrame(tick)});
sync();
})();
