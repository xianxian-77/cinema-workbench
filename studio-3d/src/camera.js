import {Vector3, MathUtils} from 'three';
import {floors, stations3} from './layout.js';

const homeYaw=.82, homeElevation=.51;
const yawByStation={script:.96, shots:.65, assets:.74, prompts:.71, video:.52, edit:.62};
const closeups={
  script:{yaw:1.36,elevation:.58,height:1.20,z:.22,half:1.32,width:1.13},
  shots:{yaw:.24,elevation:.35,height:1.40,z:.1,half:1.56,width:1.58},
  assets:{yaw:.38,elevation:.35,height:1.10,z:.1,half:1.56,width:1.58},
  prompts:{yaw:.30,elevation:.36,height:1.31,z:.12,half:1.46,width:1.38},
  video:{yaw:.38,elevation:.32,x:-1.23,height:1.34,z:.43,half:1.34,width:1.22},
  edit:{yaw:.23,elevation:.30,x:-.08,height:1.47,z:-.13,half:1.18,width:1.10}
};
const corners=floors.flatMap(f=>[-1,1].flatMap(i=>[-1,1].flatMap(j=>
  [-.30,3.10].map(h=>new Vector3(f.x+i*f.w/2,f.y+h,f.z+j*f.d/2)))));
const distance=48;

function direction(yaw,elevation) {
  return new Vector3(Math.sin(yaw)*Math.cos(elevation),Math.sin(elevation),
                     Math.cos(yaw)*Math.cos(elevation));
}

function overview(aspect,yaw,elevation,bottomInset) {
  const right=new Vector3(Math.cos(yaw),0,-Math.sin(yaw));
  const up=direction(yaw,elevation).cross(right);
  const xs=corners.map(p=>p.dot(right)), ys=corners.map(p=>p.dot(up));
  const l=Math.min(...xs),r=Math.max(...xs),b=Math.min(...ys),t=Math.max(...ys);
  const middle=floors[2],target=new Vector3(middle.x,middle.y,middle.z);
  target.addScaledVector(right,(l+r)/2-target.dot(right));
  target.addScaledVector(up,(b+t)/2-target.dot(up));
  const half=Math.max((t-b)*.53/(1-bottomInset),(r-l)*.53/aspect);
  target.addScaledVector(up,-half*bottomInset);
  return {target,yaw,elevation,half};
}

function stationView(id,aspect) {
  const station=stations3[id];
  const target=new Vector3(station.x*.42+station.foot[0]*.58,station.y+1.09,
                          station.z*.42+station.foot[1]*.58);
  const wide=id==='video'?3.55:2.85;
  return {target,yaw:yawByStation[id],elevation:.49,half:Math.max(id==='video'?2.47:2.19,wide/aspect)};
}

export function createCameraRig(camera,aspect,reducedMotion) {
  let bottomInset=0;
  const homeView=(yaw=homeYaw,elevation=homeElevation)=>overview(aspect,yaw,elevation,bottomInset);
  let view=homeView(), motion=null, focus=null, mode='overview', phase=0;
  let orbitBase=view.yaw, orbitElevation=view.elevation;
  let journey=null, detail=false, actorPoint=new Vector3();
  let overviewBase=view.yaw, swing=null, resumeAt=performance.now()+1400;
  function settleOverview(){
    overviewBase=view.yaw;swing=null;resumeAt=performance.now()+1400;
  }
  function sway(dt){
    if(reducedMotion.matches){
      if(view.yaw===overviewBase)return false;
      view=homeView(overviewBase,view.elevation);swing=null;return true;
    }
    if(!swing){
      if(performance.now()<resumeAt)return false;
      swing={elapsed:0,duration:4.8+Math.random()*1.4,
        angle:MathUtils.degToRad(1.2+Math.random()*1.0)*(Math.random()<.5?-1:1)};
    }
    swing.elapsed+=dt;
    const t=Math.min(swing.elapsed/swing.duration,1);
    const yaw=t===1?overviewBase:overviewBase+swing.angle*Math.sin(Math.PI*t)**2;
    view=homeView(yaw,view.elevation);
    if(t===1){swing=null;resumeAt=performance.now()+2300+Math.random()*2000}
    return true;
  }
  function copyView() {return {...view,target:view.target.clone()}}
  function blend(start,end,k) {
    view.target.lerpVectors(start.target,end.target,k);
    view.yaw=MathUtils.lerp(start.yaw,end.yaw,k);
    view.elevation=MathUtils.lerp(start.elevation,end.elevation,k);
    view.half=Math.exp(MathUtils.lerp(Math.log(start.half),Math.log(end.half),k));
  }
  function guide(id,length) {
    detail=false;
    if(length<.08){travel(id);return}
    focus=id;motion=null;mode='tracking';
    journey={start:copyView(),time:0,length};
  }
  function track(actor,remaining,dt){
    if(mode!=='tracking')return false;
    journey.time+=dt;
    actorPoint.copy(actor);actorPoint.y+=.75;
    const end=destination(focus);
    const radius=Math.max(1,Math.min(4,journey.length*.65));
    const arrival=1-MathUtils.smoothstep(remaining,0,radius);
    const lead=actor.clone();lead.y+=.83;
    end.target.lerpVectors(lead,end.target,arrival);
    end.half=MathUtils.lerp(Math.max(end.half,Math.min(5.1,2.7+journey.length*.17)),end.half,arrival);
    const ease=reducedMotion.matches?1:MathUtils.smoothstep(journey.time,0,.65);
    blend(journey.start,end,ease);
    if(remaining<=.001 && ease===1)finish();
    return true;
  }
  function destination(id) {
    if(id==='actor')return {target:actorPoint.clone(),yaw:orbitBase,elevation:.48,half:Math.max(2.25,2.65/aspect)};
    if(detail){
      const profile=closeups[id],s=stations3[id],narrow=innerWidth<800;
      const yaw=profile.yaw+.075*Math.sin(phase),elevation=profile.elevation+.008*(1-Math.cos(phase));
      const half=narrow&&id==='script'?Math.max(1.5,1.22/aspect):Math.max(profile.half,profile.width/aspect);
      const right=new Vector3(Math.cos(yaw),0,-Math.sin(yaw));
      const target=new Vector3(s.x+(profile.x??.05),s.y+profile.height,s.z+profile.z);
      if(narrow)target.addScaledVector(direction(yaw,elevation).cross(right),-half*.65);
      else target.addScaledVector(right,Math.min(.56*half*aspect,half*aspect-0.48));
      return {target,yaw,elevation,half};
    }
    return id ? stationView(id,aspect) : homeView();
  }
  function inspect(id){
    focus=id;phase=0;detail=true;journey=null;
    motion={start:copyView(),elapsed:0,duration:.9};mode='approach';
    if(reducedMotion.matches)finish();
  }
  function finish() {
    view=destination(focus);
    orbitBase=view.yaw;orbitElevation=view.elevation;phase=0;
    mode=detail?'detail':focus ? (reducedMotion.matches?'paused':'orbit') : 'overview';
    if(mode==='overview')settleOverview();
    motion=null;journey=null;
  }
  function travel(id) {
    if(!detail && id===focus && (mode==='orbit'||mode==='approach'))return;
    detail=false;focus=id;journey=null;
    motion={start:copyView(),elapsed:0,duration:id?1.25:.90};
    mode='approach';
    if(reducedMotion.matches)finish();
  }
  function pause() {motion=null;journey=null;mode=focus?'paused':'manual'}
  function advance(dt) {
    if(mode==='overview')return sway(dt);
    if(mode==='detail'){
      if(reducedMotion.matches)return false;
      phase+=dt*.24;view=destination(focus);return true;
    }
    if(mode==='approach'){
      if(reducedMotion.matches){finish();return true}
      motion.elapsed+=dt;
      const t=Math.min(1,motion.elapsed/motion.duration),k=t*t*(3-2*t);
      const end=destination(focus),start=motion.start;
      blend(start,end,k);
      if(t===1)finish();
      return true;
    }
    if(mode==='orbit'){
      if(reducedMotion.matches){pause();return true}
      phase+=dt*.105;
      view.yaw=orbitBase+.245*Math.sin(phase);
      view.elevation=orbitElevation+.013*(1-Math.cos(phase));
      return true;
    }
    return false;
  }
  return {
    travel,pause,advance,guide,track,inspect,
    followActor(position,length){
      actorPoint.copy(position);actorPoint.y+=.75;orbitBase=view.yaw;
      guide('actor',length);
    },
    get mode(){return mode},get id(){return focus},
    get overviewDelay(){return swing?28:Math.max(1,resumeAt-performance.now())},
    get moving(){return mode==='approach'||mode==='orbit'},
    resize(nextAspect,inset=bottomInset){
      if(nextAspect===aspect&&bottomInset===inset)return;
      bottomInset=inset;
      const old=aspect;aspect=nextAspect;
      if(mode==='overview')view=homeView(view.yaw,view.elevation);
      else if(detail&&mode==='detail')view=destination(focus);
      else if(focus==='actor')view.half=destination(focus).half;
      else if(focus && mode!=='approach')view.half*=stationView(focus,aspect).half/stationView(focus,old).half;
    },
    toggleOrbit(){
      if(mode==='orbit'||mode==='approach'||mode==='tracking'){pause();return}
      if(!focus)return;
      // Resume about the work object even after the user panned or zoomed.
      travel(focus);
    },
    rotate(dx,dy){
      pause();
      view.yaw=MathUtils.clamp(view.yaw+dx,.06,1.49);
      view.elevation=MathUtils.clamp(view.elevation+dy,.27,.95);
    },
    zoom(factor,pointerX,pointerY){
      const home=homeView(mode==='overview'?overviewBase:view.yaw,view.elevation);
      const next=MathUtils.clamp(view.half*factor,1.35,home.half);
      if(factor>=1 && next>=home.half-.0001){
        detail=false;view=home;mode='overview';focus=null;journey=null;motion=null;settleOverview();return;
      }
      pause();
      if(factor>1){
        const weight=(next-view.half)/Math.max(.0001,home.half-view.half);
        view.target.lerp(home.target,MathUtils.clamp(weight,0,1));
      }else{
        const shift=2*(view.half-next),right=new Vector3(Math.cos(view.yaw),0,-Math.sin(view.yaw));
        view.target.addScaledVector(right,pointerX*aspect*shift);
        view.target.addScaledVector(direction(view.yaw,view.elevation).cross(right),pointerY*shift);
      }
      view.half=next;
    },
    apply(){
      camera.position.copy(view.target).addScaledVector(direction(view.yaw,view.elevation),distance);
      camera.lookAt(view.target);camera.updateMatrixWorld();
      camera.left=-view.half*aspect;camera.right=-camera.left;
      camera.top=view.half;camera.bottom=-view.half;camera.updateProjectionMatrix();
    }
  };
}
