import * as T from 'three';
import {floors,stairs,stations3,floorSurface,treadCount} from './layout.js';
import {route} from './path.js';

const span=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
const mix=(a,b,t)=>[T.MathUtils.lerp(a[0],b[0],t),T.MathUtils.lerp(a[1],b[1],t)];
const length=points=>points.reduce((total,p,i)=>i?total+span(points[i-1],p):0,0);
const arrow=0,turnDot=1,distantDot=2,stairDot=3,entranceArrow=4,lockedEdge=5;
const arrowHalfLength=.33,arrowHalfWidth=.21;

function rightAngle(a,b){
  const direct=(from,to)=>route(from,to)?.length===1;
  if(a[0]===b[0]||a[1]===b[1])return direct(a,b)?[b]:null;
  for(const bend of [[a[0],b[1]],[b[0],a[1]]]){
    if(direct(a,bend)&&direct(bend,b))return [bend,b];
  }
  return null;
}

function walk(from,to){
  const direct=rightAngle(from,to);
  if(direct)return [from,...direct];
  const points=[from];
  for(const end of route(from,to)||[]){
    points.push(...(rightAngle(points.at(-1),end)||[end]));
  }
  return points;
}

function compact(points){
  const result=[];
  for(const end of points){
    const before=result.at(-2),last=result.at(-1);
    if(last&&span(last,end)<.001)continue;
    if(before&&[0,1].some(axis=>before[axis]===last[axis]&&last[axis]===end[axis])){
      result[result.length-1]=end;
    }else result.push(end);
  }
  return result;
}

function offset(point,direction,distance){
  return [point[0]+direction[0]*distance,point[1]+direction[1]*distance];
}

function stairDirection(stair){return stair.alongZ?[0,-1]:[-1,0]}

function deckPath(floor,exit){
  const incoming=stairs[floor-1];
  const start=incoming?incoming.top:stations3.script.foot,end=exit?exit.bottom:stations3.edit.foot;
  const arrival=incoming?offset(start,stairDirection(incoming),.32):start;
  const departure=exit?offset(end,stairDirection(exit),-.82):end;
  const main=walk(arrival,departure);
  if(main.length<2||!route(start,arrival)||!route(departure,end))return compact(walk(start,end));
  return compact([start,...main,end]);
}

function branch(trunk,foot){
  let best=null,cost=Infinity;
  for(let i=1;i<trunk.length;i++){
    const a=trunk[i-1],b=trunk[i],dx=b[0]-a[0],dz=b[1]-a[1],s=dx*dx+dz*dz;
    if(!s)continue;
    const k=T.MathUtils.clamp(((foot[0]-a[0])*dx+(foot[1]-a[1])*dz)/s,0,1);
    const points=walk(mix(a,b,k),foot),d=length(points);
    if(points.length>1&&d<cost){best=points;cost=d}
  }
  return best;
}

function pathMesh(parent,material,floor,bounds,build){
  const position=[],marks=[],index=[];
  const dots=[];
  function quad(center,direction,y,halfLength,halfWidth,kind,exitDistance=Infinity){
    const [dx,dz]=direction;
    const vertices=[[-halfLength,-halfWidth],[-halfLength,halfWidth],[halfLength,halfWidth],[halfLength,-halfWidth]]
      .map(([along,across])=>[center[0]+dx*along-dz*across,center[1]+dz*along+dx*across,along,across]);
    if(bounds&&vertices.some(([x,z])=>x<bounds[0]||x>bounds[2]||z<bounds[1]||z>bounds[3]))return;
    const first=position.length/3;
    for(const [x,z,along,across] of vertices){
      position.push(x,y,z);
      marks.push(along,across,Number.isFinite(exitDistance)?exitDistance-along:4,kind);
    }
    index.push(first,first+1,first+2,first,first+2,first+3);
    return true;
  }
  function pixel(center,y,halfSize,kind,exitDistance){
    if(dots.some(item=>item.kind===kind&&item.y===y&&span(center,item.center)<.14))return;
    if(quad(center,[1,0],y,halfSize,halfSize,kind,exitDistance))dots.push({center,y,kind});
  }
  build(quad,pixel);
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(position,3));
  geometry.setAttribute('mark',new T.Float32BufferAttribute(marks,4));
  geometry.setAttribute('level',new T.Float32BufferAttribute(Array(position.length/3).fill(floor),1));
  geometry.setIndex(index);
  const mesh=new T.Mesh(geometry,material);mesh.renderOrder=1;parent.add(mesh);return mesh;
}

function drawFloorPath(points,y,exit,quad,pixel,sidePath=false){
  const total=length(points);
  let travelled=0,nextDot=.24;
  for(let j=1;j<points.length;j++){
    const a=points[j-1],b=points[j],distance=span(a,b);
    if(distance<.001)continue;
    const direction=[(b[0]-a[0])/distance,(b[1]-a[1])/distance];
    const exitDistance=t=>exit&&!sidePath?total-travelled-t:Infinity;
    const at=t=>mix(a,b,t/distance);
    while(nextDot<travelled+distance){
      const along=nextDot-travelled;
      pixel(at(along),y,.065,distantDot,exitDistance(along));
      nextDot+=.58;
    }
    if(j===1&&sidePath)pixel(a,y,.047,turnDot,Infinity);
    if(j<points.length-1){
      const beforeTurn=Math.max(0,distance-.17);
      pixel(at(beforeTurn),y,.047,turnDot,exitDistance(beforeTurn));
      pixel(b,y,.047,turnDot,exitDistance(distance));
    }
    if(j>1&&distance>.2)pixel(at(.17),y,.047,turnDot,exitDistance(.17));
    const middle=distance/2,center=at(middle);
    const aligned=a[0]===b[0]||a[1]===b[1];
    if(aligned&&distance>=.92&&(!exit||span(center,exit.bottom)>=1.02)){
      quad(center,direction,y,arrowHalfLength,arrowHalfWidth,arrow,exitDistance(middle));
    }else if(distance>.32&&(!exit||span(center,exit.bottom)>=.38)){
      pixel(center,y,.047,turnDot,exitDistance(middle));
    }
    travelled+=distance;
  }
}

export function surfaceArrows(scene,flights){
  const uniforms={phase:{value:0},openLevel:{value:-1},nearView:{value:false}};
  const material=new T.ShaderMaterial({
    uniforms,depthTest:true,depthWrite:false,side:T.DoubleSide,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1,
    vertexShader:`attribute vec4 mark;attribute float level;varying vec4 vMark;varying float vLevel;varying vec2 tile;
      void main(){vMark=mark;vLevel=level;tile=position.xz;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`uniform float phase;uniform float openLevel;uniform bool nearView;varying vec4 vMark;varying float vLevel;varying vec2 tile;
      float ordered(vec2 p){vec2 a=mod(p,2.);return a.x*2.+a.y*3.-4.*a.x*a.y;}
      void main(){
        vec2 cell=floor(tile*15.);
        float rank=(4.*ordered(cell)+ordered(floor(cell*.5))+.5)/16.;
        bool boundary=abs(vLevel-openLevel)<.1;
        float kind=vMark.w;
        if(kind>4.5){
          if(!boundary||rank>=.43*(1.-smoothstep(.04,.85,vMark.z)))discard;
        }else if(kind<.5||kind>3.5){
          if(!nearView||(kind>3.5&&boundary))discard;
          float column=floor((vMark.x-(kind<.5?phase:0.))*24.+6.5);
          float row=abs(floor(vMark.y*24.+.5));
          float width=column<=6.?1.:max(0.,4.-floor((column-7.)*.8));
          if(column<0.||column>12.||row>width)discard;
        }else{
          if((kind<1.5&&!nearView)||(kind>1.5&&kind<2.5&&nearView))discard;
          if(boundary&&rank>=smoothstep(.03,.85,vMark.z))discard;
        }
        gl_FragColor=vec4(0.,0.,0.,1.);
      }`
  });
  const decks=[],steps=[];
  for(const floor of floors){
    const i=floor.id,exit=stairs[i],trunk=deckPath(i,exit);
    const bounds=[floor.x-floor.w/2,floor.z-floor.d/2,floor.x+floor.w/2,floor.z+floor.d/2];
    const y=floor.y+floorSurface;
    decks.push(pathMesh(scene,material,i,bounds,(quad,pixel)=>{
      drawFloorPath(trunk,y,exit,quad,pixel);
      if(i>0&&exit){
        for(const s of Object.values(stations3).filter(s=>s.floor===i)){
          const side=branch(trunk,s.foot);
          if(side&&length(side)>.24)drawFloorPath(compact(side),y,exit,quad,pixel,true);
        }
      }
      if(exit){
        const direction=stairDirection(exit);
        const landing=distance=>offset(exit.bottom,direction,-distance);
        quad(landing(.52),direction,y,arrowHalfLength,arrowHalfWidth,entranceArrow);
        quad(landing(.43),direction,y,.425,exit.width*.48,lockedEdge,.43);
      }
    }));
    if(!exit)continue;
    steps.push(pathMesh(flights[i],material,i+1,null,(_,pixel)=>{
      for(let n=0;n<treadCount;n+=2){
        const center=mix(exit.bottom,exit.top,(n+.5)/treadCount);
        const y=T.MathUtils.lerp(floor.y,exit.to.y,(n+1)/treadCount)+floorSurface;
        pixel(center,y,.069,stairDot,Infinity);
      }
    }));
  }
  let open=-1,shown=true,lastPhase=-1;
  function visibility(){
    decks.forEach((mesh,i)=>{mesh.visible=shown&&i<=open});
    steps.forEach((mesh,i)=>{mesh.visible=shown&&i<open});
  }
  return {
    setProjection(pixelsPerMetre,overview){
      uniforms.nearView.value=!overview&&pixelsPerMetre>=(uniforms.nearView.value?64:76);
    },
    setLevel(level){open=level;uniforms.openLevel.value=level;visibility()},
    update(time,visible,quiet){
      const changed=visible!==shown;
      if(changed){shown=visible;visibility()}
      if(!shown||!uniforms.nearView.value)return changed;
      const frame=quiet?0:Math.floor(time/100);
      if(frame===lastPhase)return changed;
      lastPhase=frame;uniforms.phase.value=.028*Math.sin((frame%32)*Math.PI/16);return true;
    }
  };
}
