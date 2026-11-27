import * as THREE from 'three';
import {floors,stations3} from './layout.js';

const ink='#182426', dark='#2a464c', sea='#517d83', foam='#accdc3', paper='#e9e4d3', coral='#df7868';
const width=512, height=256;

function shape(ctx, data, fill, stroke=ink, weight=3) {
  const path=new Path2D(data);
  if(fill){ctx.fillStyle=fill;ctx.fill(path)}
  if(stroke){ctx.lineWidth=weight;ctx.strokeStyle=stroke;ctx.stroke(path)}
}
function circle(ctx,x,y,r,fill){
  ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fillStyle=fill;ctx.fill();
}
function sky(ctx, background) {
  ctx.fillStyle=background;ctx.fillRect(0,0,width,height);
}
function bird(ctx,x,y,size) {
  ctx.save();ctx.translate(x,y);ctx.scale(size,size);
  shape(ctx,'M-46 4 Q-27 -18 -4 0 Q14 -25 49 -19 Q20 -10 3 11 Q-19 -1 -46 4Z',ink,null);
  ctx.restore();
}
function wave(ctx,x,y,size) {
  ctx.save();ctx.translate(x,y);ctx.scale(size,size);
  shape(ctx,'M-90 40 Q-40 40 -19 10 Q4 -28 39 -22 Q70 -17 46 1 Q62 -18 35 -9 Q18 -2 23 14 Q32 38 87 41 Q24 53 4 28 Q-5 17 2 5 Q-24 42 -90 40Z',foam,ink,2);
  shape(ctx,'M-54 39 Q-17 29 -9 9 M28 21 Q42 41 69 41',null,sea,1.8);
  ctx.restore();
}
function harbour(ctx) {
  sky(ctx,foam);circle(ctx,117,72,49,coral);
  shape(ctx,'M0 165 L78 108 101 121 173 79 225 133 274 111 353 158 395 137 512 181 512 256 0 256Z',sea);
  shape(ctx,'M0 196 Q99 152 184 184 Q239 147 333 162 Q418 136 512 159 L512 256 0 256Z',dark);
  for(let i=0;i<8;i++)shape(ctx,'M'+(i*77-40)+' '+(207+i%3*12)+'q23 -7 50 0',null,foam,2);
  for(const [x,y,s] of [[322,48,.39],[360,60,.26],[266,81,.2]])bird(ctx,x,y,s);
}
function chart(ctx) {
  sky(ctx,paper);
  for(let i=0;i<11;i++)shape(ctx,'M'+(i*48)+' 0v256',null,foam,1);
  for(let i=0;i<6;i++)shape(ctx,'M0 '+i*48+'h512',null,foam,1);
  shape(ctx,'M0 0H198 Q184 38 131 68 Q96 89 128 109 Q149 140 81 165 Q46 187 66 216 L11 256 H0Z',sea);
  shape(ctx,'M512 256H279 Q314 219 351 212 Q395 206 382 180 Q370 149 435 137 Q490 129 512 95Z',sea);
  ctx.setLineDash([11,7]);shape(ctx,'M100 207 Q245 194 216 127 Q194 64 329 59',null,coral,5);ctx.setLineDash([]);
  for(const [x,y] of [[100,207],[216,127],[329,59]]){circle(ctx,x,y,8,ink);circle(ctx,x,y,4,paper)}
  ctx.save();ctx.translate(422,58);
  circle(ctx,0,0,28,foam);shape(ctx,'M0 -35L8 -3 0 0 -9 3Z',ink);
  shape(ctx,'M0 35L-8 3 0 0 9 -3Z',paper);ctx.restore();
}
function flight(ctx){
  sky(ctx,sea);circle(ctx,329,115,83,coral);
  for(let i=0;i<7;i++){const x=-40+i*85;shape(ctx,'M'+x+' 232q37 -15 78 -3',null,foam,2)}
  ctx.save();ctx.translate(34,15);
  shape(ctx,'M57 174 Q116 162 162 118 Q144 90 106 33 Q150 42 182 60 Q218 85 246 97 Q266 97 288 79 Q321 57 351 76 Q369 91 392 84 L425 82 396 97 Q375 110 346 106 Q321 110 295 130 Q253 166 192 170 Q151 172 91 190 L123 163Z',paper);
  shape(ctx,'M171 127 Q143 104 121 65 Q187 87 216 114 Q193 102 175 98 Q192 121 210 131Z',dark);
  shape(ctx,'M127 160 Q175 145 212 146 Q198 156 166 164L100 182Z',ink,null);
  circle(ctx,350,84,3,ink);ctx.restore();
}
function tide(ctx){
  sky(ctx,foam);circle(ctx,99,69,45,coral);
  shape(ctx,'M0 140 Q54 129 95 113 L134 129 182 100 231 149 300 138 339 161 420 140 512 166 V256 H0Z',sea);
  shape(ctx,'M0 195 Q72 184 126 197 Q188 166 233 185 Q316 159 370 173 Q420 161 512 140V256H0Z',dark);
  shape(ctx,'M338 156L345 60H367L379 163Z',paper);
  shape(ctx,'M342 111L371 94 373 111 340 129Z',coral);
  shape(ctx,'M340 57V47H371V57Z',ink);
  shape(ctx,'M342 46L356 32 371 46Z',coral);circle(ctx,355,52,3,foam);
  wave(ctx,64,202,.67);wave(ctx,220,177,.92);wave(ctx,414,215,.81);
  for(const [x,y,s] of [[203,49,.30],[244,66,.23]])bird(ctx,x,y,s);
}
function audioPrint(ctx){
  sky(ctx,dark);
  for(let track=0;track<3;track++){
    let data='M14 '+(52+track*74);
    for(let x=16;x<500;x+=4){
      const amplitude=Math.exp(-Math.pow((x-230-track*26)/121,2))*28+2;
      data+=' L'+x+' '+(52+track*74+amplitude*Math.sin(x*.07+track)*Math.cos(x*.021));
    }
    shape(ctx,data,null,[coral,paper,foam][track],4);
  }
  for(let x=16;x<512;x+=20)shape(ctx,'M'+x+' 239v'+(x%40===16?-10:-4),null,foam,2);
}

export function exampleVideoFrame(index){
  const frame=document.createElement('canvas');frame.width=width;frame.height=height;
  [harbour,chart,tide][index%3](frame.getContext('2d'));return frame;
}

// All wall prints share one offline-generated texture and a single mesh.
export function installPrints(scene) {
  const sheet=document.createElement('canvas');sheet.width=width*2;sheet.height=height*3;
  const ctx=sheet.getContext('2d');
  const positions=[],uv=[],indices=[];
  function plate(index,paint,floorId,x,y,z,w,h,alongLeftWall=false) {
    const col=index%2,row=Math.floor(index/2),floor=floors[floorId];
    ctx.save();ctx.translate(col*width,row*height);ctx.beginPath();
    ctx.rect(0,0,width,height);ctx.clip();paint(ctx);ctx.restore();
    const first=positions.length/3;
    for(const [u,v] of [[0,0],[1,0],[1,1],[0,1]]){
      const offset=(u-.5)*w;
      positions.push(floor.x+x+(alongLeftWall?0:offset),floor.y+y+(v-.5)*h,
                     floor.z+z+(alongLeftWall?-offset:0));
      uv.push((col*width+1+u*(width-2))/sheet.width,1-(row*height+1+(1-v)*(height-2))/sheet.height);
    }
    indices.push(first,first+1,first+2,first,first+2,first+3);
  }
  plate(0,harbour,0,-2.243,1.86,0,2.40,1.28,true);
  plate(1,chart,1,-3.53,1.72,-.62,1.70,.95,true);
  plate(2,flight,2,-2.28,1.94,0,2.95,1.02,true);
  const set=stations3.video;
  plate(3,tide,3,set.x-floors[3].x,1.44,set.z-floors[3].z-.784,3.91,2.18);
  plate(4,audioPrint,4,-2.33,1.83,-.06,2.45,.88,true);
  const texture=new THREE.CanvasTexture(sheet);texture.colorSpace=THREE.SRGBColorSpace;
  const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));geo.setIndex(indices);
  scene.add(new THREE.Mesh(geo,new THREE.MeshBasicMaterial({map:texture})));
  return level=>geo.setDrawRange(0,6*(level+1));
}
