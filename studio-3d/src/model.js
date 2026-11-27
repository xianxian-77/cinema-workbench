import * as T from 'three';
import {LineSegments2} from 'three/addons/lines/LineSegments2.js';
import {LineSegmentsGeometry} from 'three/addons/lines/LineSegmentsGeometry.js';
import {LineMaterial} from 'three/addons/lines/LineMaterial.js';
import {installPrints} from './prints.js';
import {stations3, chair, floors, stairs, divider, furnishings, floorSurface, treadCount} from './layout.js';
import {surfaceArrows} from './surface-arrows.js';
export {stations3} from './layout.js';
const ivory=0xe9e4d3, mint=0xa8c9c1, teal=0x486e76, red=0xdd7869;
const ink=0x151919, pale=ivory, mid=mint, gray=teal;
const material=new T.MeshBasicMaterial({color:0xffffff,vertexColors:true,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1});
const box=new T.BoxGeometry(),cyl=new T.CylinderGeometry(.5,.5,1,16),cone=new T.ConeGeometry(.5,1,12),orb=new T.SphereGeometry(.5,12,8);
const mats=new Map(),edges=new Map();
// Color each exterior face of one slab. Stacked boxes with the same upper plane
// compete in the depth buffer as the camera orbits.
const slabs = new Map();
function slab(parent,x,top,z,w,h,d,tread,stairSide) {
  const key=stairSide?tread+stairSide:tread;
  if(!slabs.has(key)){
    const geometry=box.clone(),colors=[];
    const normals=geometry.attributes.normal;
    for(let i=0;i<normals.count;i++){
      const stringer=stairSide==='x'?Math.abs(normals.getX(i)):stairSide==='z'?Math.abs(normals.getZ(i)):0;
      const color=new T.Color(normals.getY(i)>.5?tread:stringer>.5?mint:ink);
      colors.push(color.r,color.g,color.b);
    }
    geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
    slabs.set(key,geometry);
  }
  return shape(parent,slabs.get(key),x,top-h/2,z,w,h,d,0xffffff);
}
function group(parent,x=0,y=0,z=0,angle=0){const g=new T.Group();parent.add(g);g.position.set(x,y,z);g.rotation.y=angle;return g}
function shape(p,geo,x,y,z,w,h,d,color=ivory,tilt=0){
 const m=new T.Mesh(geo,material);m.userData.tint=color;m.position.set(x,y,z);m.scale.set(w,h,d);m.rotation.x=tilt;p.add(m);return m;
}
const B=(p,x,y,z,w,h,d,c,r)=>shape(p,box,x,y,z,w,h,d,c,r),C=(p,x,y,z,w,h,d,c,r)=>shape(p,cyl,x,y,z,w,h,d,c,r),S=(p,x,y,z,w,h,d,c)=>shape(p,orb,x,y,z,w,h,d,c);
function rod(p,a,b,th=.035,color=ink){const u=new T.Vector3(...a),v=new T.Vector3(...b),q=shape(p,cyl,0,0,0,th,u.distanceTo(v),th,color);q.position.copy(u).lerp(v,.5);q.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),v.sub(u).normalize());return q}
function line(p,coords,color=gray){const a=new T.BufferGeometry().setFromPoints(coords.map(v=>new T.Vector3(...v)));const m=new T.Line(a,new T.LineBasicMaterial({color}));p.add(m)}
// Collapse static solids into instances and technical edges into one line buffer per ink color.
function batch(root){
 root.updateWorldMatrix(true,true);const inv=root.matrixWorld.clone().invert(),buckets=new Map(),lines=new Map(),v=new T.Vector3();
 const segment=(color,a,b,m)=>{let out=lines.get(color);if(!out)lines.set(color,out=[]);for(const n of [a,b]){v.copy(n).applyMatrix4(m);out.push(v.x,v.y,v.z)}};
 root.traverse(o=>{if(!o.isMesh&&!o.isLine)return;const mat=new T.Matrix4().multiplyMatrices(inv,o.matrixWorld),arr=o.geometry.attributes.position;
 if(o.isLine){for(let i=1;i<arr.count;i++)segment(o.material.color.getHex(),new T.Vector3().fromBufferAttribute(arr,i-1),new T.Vector3().fromBufferAttribute(arr,i),mat);return}
 let id=null,act=null;for(let n=o;n;n=n.parent){id??=n.userData.station;act??=n.userData.action;if(n===root)break}
 if(!buckets.has(o.geometry))buckets.set(o.geometry,[]);buckets.get(o.geometry).push([mat,o.userData.tint,id,act]);
 if(!edges.has(o.geometry))edges.set(o.geometry,new T.EdgesGeometry(o.geometry,29).attributes.position);const e=edges.get(o.geometry);
 for(let i=0;i<e.count;i+=2)segment(ink,new T.Vector3().fromBufferAttribute(e,i),new T.Vector3().fromBufferAttribute(e,i+1),mat);
 });
 root.clear();for(const [geo,rows] of buckets){if(!geo.hasAttribute('color'))geo.setAttribute('color',new T.Float32BufferAttribute(new Float32Array(geo.attributes.position.count*3).fill(1),3));
 const mesh=new T.InstancedMesh(geo,material,rows.length);mesh.userData.ids=[];rows.forEach(([mat,tint,id,act],i)=>{mesh.setMatrixAt(i,mat);mesh.setColorAt(i,new T.Color(tint));mesh.userData.ids.push([id,act])});root.add(mesh)}
 for(const [color,positions] of lines){
   const geometry=new LineSegmentsGeometry().setPositions(positions);
   // Connected pixel strokes only need the middle quad. Slightly extended
   // square ends meet at each corner without two extra quads per segment.
   geometry.setDrawRange(6,6);
   if(!mats.has(color)){
     const pen=new LineMaterial({color,linewidth:color===ink?2.35:1.55,worldUnits:false,depthWrite:false});
     // A screen-width stroke straddles two faces. Give it at most 4 mm of
     // clearance from its own surface while keeping foreground occlusion.
     pen.vertexShader=pen.vertexShader.replace('offset *= linewidth;', `
       offset += (position.y < .5 ? -.55 : .55) * dir;
       offset *= linewidth;`).replace('clip.xy += offset;', `clip.xy += offset;
       float worldPixel = 2.0 / (projectionMatrix[1][1] * resolution.y);
       clip.z -= min(0.004, 0.55 * linewidth * worldPixel) * abs(projectionMatrix[2][2]);`);
     mats.set(color,pen);
   }
   const strokes=new LineSegments2(geometry,mats.get(color));
   strokes.renderOrder=2;
   root.add(strokes);
 }
}
function desk(p,w,d,h){B(p,0,h,0,w,.12,d,pale);for(const x of [-1,1])for(const z of [-1,1])B(p,x*(w/2-.14),(h-.06)/2,z*(d/2-.12),.095,h-.06,.095);B(p,0,h-.17,-d/2+.13,w-.22,.24,.07)}
function plant(p,x,y,z,s=1){const g=group(p,x,y,z);g.scale.setScalar(s);C(g,0,.16,0,.36,.32,.36);C(g,0,.31,0,.38,.04,.38,ink);for(let j=0;j<7;j++){const a=j*2.4,h=.55+.24*Math.cos(j),dx=.20*Math.cos(a),dz=.20*Math.sin(a);rod(g,[0,.32,0],[dx,h,dz],.016);const leaf=S(g,dx,h,dz,.11,.23,.095,j%2?mid:pale);leaf.rotation.z=dx*3;leaf.rotation.x=dz*3}}
function easel(p,w,h){for(const x of [-1,1]){B(p,x*(w/2-.11),h/2,.04,.075,h,.085,mid,-.14);rod(p,[x*(w/2-.12),h-.16,-.11],[x*(w/2-.12),0,-.54],.07)}const frame=group(p,0,h*.60,.02);frame.rotation.x=-.14;B(frame,0,0,0,w,h*.74,.1,pale);B(frame,0,0,.065,w-.15,h*.74-.15,.04);B(frame,0,-h*.36,.13,w+.12,.09,.25,pale);return frame}
function photo(p,x,y,z,w,h,variant=0){B(p,x,y,z,w,h,.022,ivory);const zz=z+.013;line(p,[[x-w*.44,y-h*.31,zz],[x-w*.21,y+h*.04,zz],[x-w*.1,y-h*.03,zz],[x+w*.15,y+h*.25,zz],[x+w*.43,y-h*.15,zz]],ink);line(p,[[x-w*.42,y-h*.33,zz],[x+w*.42,y-h*.33,zz]],gray);if(variant%2)C(p,x-w*.23,y+h*.24,zz+.01,h*.15,.012,h*.15,mid,Math.PI/2)}
function tripod(p,x,y,z,h){C(p,x,y+h*.6,z,.075,h*.6,.075,ink);for(const a of [0,2.1,4.2])rod(p,[x,y+h*.64,z],[x+.32*Math.cos(a),y,z+.32*Math.sin(a)],.055,gray)}
// Frame drawings follow the short film: coast, bottle, map, lighthouse, lamp, boat.
function thumbnail(panel, x, y, z, w, h, shot) {
  B(panel, x, y, z, w, h, .022);
  const pen = (points, color = ink) => line(panel,
    points.map(([u,v]) => [x + u*w, y + v*h, z + .015]), color);
  const horizon = [[-.43,-.20],[-.21,-.18],[.03,-.21],[.18,-.17],[.42,-.20]];
  const drawings = [
    [[[-.43,-.16],[-.34,.02],[-.20,.15],[-.08,.03],[.10,-.08],[.42,-.16]], horizon],
    [[[-.21,-.25],[-.25,-.12],[.02,.10],[.09,.11],[.22,.26],[.30,.20],[.16,.05],[.16,-.02],[-.12,-.28],[-.21,-.25]]],
    [[[-.40,-.18],[-.35,.22],[-.10,.14],[.10,.24],[.39,.16],[.33,-.21],[.08,-.15],[-.13,-.26],[-.40,-.18]], [[-.12,-.17],[-.07,.09]],[[.08,-.10],[.12,.17]]],
    [[[-.21,-.22],[-.16,.17],[.01,.17],[.06,-.22]], [[-.19,.2],[-.07,.32],[.04,.2],[-.19,.2]],horizon],
    [[[-.39,-.10],[-.17,.12],[.02,.10],[.09,-.05],[-.11,-.18],[-.39,-.10]],[[.09,.07],[.40,.28]],[[.11,-.02],[.40,-.19]]],
    [[[-.38,-.10],[.38,-.10],[.19,-.25],[-.17,-.25],[-.38,-.10]],[[0,-.10],[0,.32],[.25,-.04],[0,-.04]]]
  ];
  for (const stroke of drawings[shot % drawings.length]) pen(stroke);
}

function dressStudio(fixed, stations, board, backdropZ) {
  const {script, shots, assets, prompts, video, edit} = stations;

  // Writing bay: jointed task lamp, printed pages and drawers under the desk.
  C(script,1.01,.94,-.29,.31,.045,.31,ink);
  rod(script,[1.01,.96,-.29],[.89,1.41,-.29],.045,gray);
  rod(script,[.89,1.41,-.29],[.62,1.57,-.23],.045,ink);
  shape(script,cone,.60,1.50,-.23,.28,.18,.28,ink);
  B(script,-.91,.483,-.03,.62,.566,.69);
  for (const height of [.40,.65]) {
    B(script,-.91,height,.33,.57,.20,.035);
    B(script,-.91,height,.36,.18,.035,.025,ink);
  }


  // A contact sheet and a wall clock mark the planning side of the studio.
  const pinboard = group(fixed,stations3.shots.x,stations3.shots.y+1.92,floors[1].z-floors[1].d/2+.10);
  B(pinboard,0,0,0,2.34,1.24,.06);
  for(let i=0;i<6;i++) thumbnail(pinboard,-.72+(i%3)*.72,.26-Math.floor(i/3)*.49,.06,.59,.36,i);
  const clock = group(fixed,floors[1].x-.34,floors[1].y+2.30,floors[1].z-floors[1].d/2+.10);
  C(clock,0,0,0,.58,.065,.58,ink,Math.PI/2);
  C(clock,0,0,.043,.51,.02,.51,ivory,Math.PI/2);
  line(clock,[[-.11,.10,.06],[0,0,.06],[.13,.07,.06]],ink);
  B(shots,0,.65,.36,.82,.04,.39,gray);
  for(let i=0;i<3;i++) B(shots,-.24+i*.24,.687,.36,.19,.025,.25);

  // The archive houses the physical props used in the storyboard.
  for(let i=0;i<3;i++) {
    C(assets,-.42,.83+i*.11,.03,.51,.08,.51,i===1?gray:ivory);
    B(assets,-.42,.83+i*.11,.29,.21,.042,.018);
  }
  B(assets,-.20,2.09,-.01,.95,.13,.45,gray);
  B(assets,-.20,2.21,-.01,.81,.11,.39);
  const mat = group(prompts,0,.013,0);
  B(mat,0,0,0,2.56,.018,2.16,red);
  for(const scale of [1,.94]) {
    const x=1.20*scale,z=.98*scale;
    line(mat,[[-x,.012,-z],[x,.012,-z],[x,.012,z],[-x,.012,z],[-x,.012,-z]],gray);
  }
  for(let i=0;i<19;i++) for(const side of [-1,1]) {
    const x=-1.18+i*.13;
    line(mat,[[x,.012,side*1.08],[x,.012,side*1.15]],gray);
  }
  B(board,.41,-.74,.19,.53,.06,.065,ink);

  // The harbour set has a miniature rigged boat, a working stage lamp and an overhead truss.
  const boat=group(video,.12,.235,.04);
  B(boat,0,.17,0,.98,.19,.34,gray);
  B(boat,0,.29,0,1.20,.06,.41,red);
  B(boat,-.02,.74,0,.042,.90,.042,ink);
  const sail=new T.Shape();
  sail.moveTo(0,0);sail.lineTo(0,.70);sail.lineTo(.41,.05);sail.closePath();
  const sailGeo=new T.ShapeGeometry(sail);
  shape(boat,sailGeo,.01,.44,.02,1,1,1,ivory);
  rod(boat,[-.54,.32,0],[-.02,1.16,0],.016,gray);
  for(const x of [-1.48,1.48]) {
    C(video,x,2.62,-.65,.20,.29,.20,ink,.35);
    rod(video,[x,2.68,-.78],[x,2.75,-.60],.035);
  }
  for(let row=0;row<2;row++) {
    const x=row*.83-.24,y=2.12+row*.18;
    line(video,[[x-.39,y,backdropZ],[x-.28,y+.07,backdropZ],[x-.17,y+.06,backdropZ],[x-.06,y+.13,backdropZ],[x+.06,y+.04,backdropZ],[x+.21,y+.03,backdropZ]],gray);
  }
  for(let i=0;i<3;i++) B(video,-1.78+i*.16,.26,1.04,.10,.025,.20,ink);

  // The editing bench gets nearfield monitors, a rack and a chair parked to one side.
  for(const x of [-.84,.71]) {
    B(edit,x,1.09,-.21,.25,.35,.22,gray);
    C(edit,x,1.07,-.08,.15,.027,.15,ink,Math.PI/2);
    C(edit,x,1.19,-.08,.06,.027,.06,ivory,Math.PI/2);
  }
  B(edit,-.78,.44,-.01,.54,.70,.77,ink);
  for(let i=0;i<3;i++) {
    B(edit,-.78,.25+i*.17,.39,.48,.13,.034,gray);
    B(edit,-.80,.25+i*.17,.414,.23,.025,.015,ink);
  }
  const seat=group(fixed,chair.x,chair.y,chair.z);
  seat.userData.station='edit';
  C(seat,0,.26,0,.095,.45,.095,ink);
  B(seat,0,.49,0,.62,.12,.55,gray);
  B(seat,0,.80,.24,.59,.50,.07);
  for(const [x,z] of [[.26,0],[-.26,0],[0,.26],[0,-.26]]) {
    rod(seat,[0,.13,0],[x,.09,z],.055);
    S(seat,x,.06,z,.10,.10,.10,ink);
  }
}

function wallArt(parent) {
  const writing=group(parent,floors[0].x,floors[0].y,floors[0].z);
  const notes=group(writing,-.53,1.66,-floors[0].d/2+.09);
  B(notes,0,0,0,1.56,.63,.07,teal);
  for(let i=0;i<3;i++){
    B(notes,-.47+i*.45,0,.06,.36,.43,.012,ivory);
    B(notes,-.47+i*.45,.19,.075,.12,.06,.015,red);
    for(let j=0;j<3;j++)line(notes,[[-.60+i*.45,.08-j*.085,.074],[-.37+i*.45,.08-j*.085,.074]],ink);
  }

  const branch=floors[1];
  const roomMark=group(parent,divider.x+.062,branch.y+1.08,divider.z+.13,Math.PI/2);
  B(roomMark,0,0,0,1.36,.80,.018,teal);
  // Three archival silhouettes on the divider facing the prop room.
  for(let i=0;i<3;i++){
    B(roomMark,-.43+i*.43,0,.023,.36,.63,.012,ivory);
    C(roomMark,-.43+i*.43,-.03,.04,.13,.26,.07,i===1?red:teal);
    B(roomMark,-.43+i*.43,.12,.04,.09,.08,.07,ink);
  }
  const design=floors[2],gallery=group(parent,design.x-design.w/2+.07,design.y+.83,design.z+.01,Math.PI/2);
  B(gallery,0,0,0,2.70,.91,.06,ink);
  for(let i=0;i<4;i++){
    thumbnail(gallery,-.98+i*.65,0,.052,.54,.57,i+1);
    for(const y of [-.39,.39])for(const dx of [-.12,.12])B(gallery,-.98+i*.65+dx,y,.047,.08,.043,.008,mint);
  }

  const edit=floors[4],suite=group(parent,edit.x,edit.y,edit.z);
  const reels=group(suite,-edit.w/2+.09,1.10,0,Math.PI/2);
  B(reels,0,0,0,2.57,.90,.07,teal);
  for(let i=0;i<3;i++) {
    const x=(i-1)*.78;
    C(reels,x,0,.09,.63,.08,.63,i===1?red:mint,Math.PI/2);
    for(let k=0;k<5;k++) {
      const a=k*Math.PI*2/5;
      C(reels,x+Math.cos(a)*.18,Math.sin(a)*.18,.144,.108,.018,.108,ink,Math.PI/2);
    }
    C(reels,x,0,.144,.08,.019,.08,ivory,Math.PI/2);
  }
  const waveform=group(suite,-.45,1.90,-edit.d/2+.09);
  B(waveform,0,0,0,2.39,.64,.055,teal);
  for(let i=0;i<39;i++) {
    const h=.035+.36*Math.abs(Math.sin(i*1.88)*Math.cos(i*.38));
    B(waveform,-1.08+i*.057,0,.041,.026,h,.015,i%5===0?red:mint);
  }
}

function furnishRooms(fixed) {
  // The model and navigator share each cabinet's position, size and wall axis.
  function piece(name) {
    const item=furnishings[name];
    const root=group(fixed,item.x,item.y,item.z,item.a);
    root.userData.station=item.station;
    return root;
  }
  function casework(root,width,depth,height,color) {
    B(root,0,.095,0,width-.17,.142,depth-.08,ink);
    const upright=height-.0375;
    B(root,0,upright/2,-depth/2+.043,width-.14,upright,.07,color);
    for(const side of [-1,1]) B(root,side*(width/2-.035),upright/2,0,.07,upright,depth,color);
    B(root,0,height,0,width+.032,.075,depth+.032,ivory);
  }
  function drawers(root,width,depth,bottom,height,rows) {
    for(let i=0;i<rows;i++){
      const y=bottom+(i+.5)*height/rows;
      B(root,0,y,depth/2-.03,width-.12,height/rows-.026,.055,i%2?mint:teal);
      B(root,0,y,depth/2+.012,.24,.038,.035,ink);
    }
  }
  function libraryRow(root,x,y,z,count) {
    const covers=[red,mint,ivory,teal,ink];
    for(let i=0;i<count;i++){
      const h=.30+(i*7%5)*.04;
      B(root,x+i*.13,y+h/2,z,.105,h,.28,covers[i%5]);
      B(root,x+i*.13,y+h*.72,z+.144,.064,.035,.008,i%5===2?ink:ivory);
    }
  }
  const library=piece('bookcase');
  casework(library,1.93,.54,1.22,teal);
  for(const y of [.16,.69])B(library,0,y,.02,1.82,.055,.47,red);
  libraryRow(library,-.76,.20,.06,12);
  libraryRow(library,-.76,.73,.06,8);
  for(let i=0;i<3;i++)B(library,.55,.76+i*.095,.06,.47,.08,.29,i%2?red:ivory);
  plant(library,.65,1.26,.02,.88);
  const writingChair=piece('writingChair');
  for(const x of [-.23,.23])for(const z of [-.22,.22])
    B(writingChair,x,.201,z,.06,.358,.06,ink);
  B(writingChair,0,.45,0,.67,.14,.64,red);
  B(writingChair,0,.73,-.26,.64,.44,.09,teal);
  B(writingChair,0,.76,-.198,.45,.21,.035,mint);

  const cardFile=piece('cardFile');
  casework(cardFile,1.35,.49,.98,red);
  for(const side of [-1,1]){
    const column=group(cardFile,side*.315,0,0);
    drawers(column,.69,.49,.17,.75,3);
  }
  B(cardFile,-.31,1.06,-.02,.49,.09,.30,ink);
  B(cardFile,-.30,1.13,-.02,.43,.045,.28,ivory);
  C(cardFile,.39,1.11,0,.15,.17,.15,teal);
  for(let i=0;i<3;i++)rod(cardFile,[.35+i*.033,1.13,0],[.32+i*.07,1.38,.017],.018,ink);

  // A costume rail and fitting bust make the right room legible across the landing.
  const wardrobe=piece('wardrobe');
  B(wardrobe,0,.14,0,1.56,.18,.73,teal);
  for(const x of [-.72,.72])B(wardrobe,x,1.01,-.12,.055,1.68,.055,ink);
  rod(wardrobe,[-.76,1.85,-.12],[.76,1.85,-.12],.055,red);
  const coat=new T.Shape();
  coat.moveTo(-.11,.48);coat.lineTo(-.34,.36);coat.lineTo(-.46,.06);
  coat.lineTo(-.32,-.01);coat.lineTo(-.23,.10);coat.lineTo(-.26,-.45);
  coat.lineTo(.26,-.45);coat.lineTo(.23,.10);coat.lineTo(.32,-.01);
  coat.lineTo(.46,.06);coat.lineTo(.34,.36);coat.lineTo(.11,.48);coat.closePath();
  const fabric=new T.ExtrudeGeometry(coat,{depth:.08,bevelEnabled:false});
  for(const [x,c] of [[-.43,red],[.25,mint]]){
    line(wardrobe,[[x,1.84,-.12],[x,1.72,-.12],[x-.17,1.62,-.12],[x+.17,1.62,-.12],[x,1.72,-.12]],ink);
    shape(wardrobe,fabric,x,1.22,-.12,.72,.89,.72,c);
    line(wardrobe,[[x-.055,1.62,-.05],[x,1.50,-.05],[x+.06,1.62,-.05]],ink);
    line(wardrobe,[[x,1.50,-.05],[x,.91,-.05]],ink);
  }
  C(wardrobe,.54,.57,.19,.054,.66,.054,ink);
  S(wardrobe,.54,.99,.19,.35,.49,.24,ivory);
  S(wardrobe,.54,1.34,.19,.21,.27,.20,teal);
  B(wardrobe,-.39,.36,.15,.61,.21,.35,ivory);

  const plans=piece('flatFile');
  casework(plans,2.58,.52,.66,teal);
  drawers(plans,2.58,.52,.12,.48,4);
  B(plans,.64,.735,.015,.77,.055,.35,ivory);
  for(let i=0;i<3;i++){
    const tube=C(plans,-.76,.80+i%2*.09,-.11+i*.09,.115,.75,.115,i===1?mint:ivory);
    tube.rotation.z=Math.PI/2;
  }
  B(plans,.12,.92,-.09,.22,.45,.19,red);
  for(let i=0;i<4;i++)rod(plans,[.09+i*.025,1.10,-.09],[.035+i*.056,1.33+i%2*.08,-.095],.022,ink);

  const cart=piece('cameraCart');
  for(const x of [-.71,.71])for(const z of [-.17,.17])S(cart,x,.09,z,.15,.16,.14,ink);
  for(const y of [.21,.66,1.01])B(cart,0,y,0,1.65,.075,.50,y>.9?mint:teal);
  for(const x of [-.76,.76])for(const z of [-.20,.20])B(cart,x,.62,z,.045,.81,.045,ink);
  for(let i=0;i<2;i++){
    B(cart,-.43+i*.82,.41,0,.65,.30,.39,ink);
    B(cart,-.43+i*.82,.42,.204,.21,.035,.018,ivory);
  }
  for(const x of [-.51,-.15,.28])C(cart,x,.83,0,.20,.24,.20,ink);
  C(cart,-.09,1.22,-.05,.065,.35,.065,ink);
  B(cart,-.09,1.46,-.06,.84,.48,.10,ink);
  thumbnail(cart,-.09,1.46,.006,.73,.37,5);

  const sofa=piece('listeningBench');
  B(sofa,0,.19,0,2.03,.18,.67,ink);
  B(sofa,0,.34,0,2.14,.19,.73,red);
  B(sofa,0,.72,-.30,2.05,.58,.14,teal);
  for(const x of [-.49,.49]){
    B(sofa,x,.48,.07,.93,.17,.54,mint);
    B(sofa,x,.775,-.187,.89,.42,.13,mint);
    line(sofa,[[x-.35,.72,-.117],[x-.22,.70,-.117],[x+.35,.73,-.117]],teal);
  }
  for(const x of [-1.01,1.01])B(sofa,x,.56,.01,.13,.37,.70,red);
  const rack=piece('soundRack');
  casework(rack,.87,.8,1.50,ink);
  drawers(rack,.87,.80,.17,.57,3);
  for(let i=0;i<2;i++){
    const y=.95+i*.30;
    B(rack,0,y,.373,.73,.26,.055,teal);
    for(const x of [-.17,.17]){
      B(rack,x,y,.407,.238,.15,.015,ivory);
      line(rack,[[x-.067,y-.044,.422],[x+.034,y+.048,.422]],red);
    }
  }
  C(rack,0,1.58,0,.58,.09,.58,ivory);
  C(rack,0,1.65,0,.51,.055,.51,teal);
}

function buildArchitecture(fixed,shellOnly=false) {
  function wall(group, side, start, end, fixedAxis, height, finish) {
    if(end-start<.1)return;
    const center=(start+end)/2;
    if(side==='back')B(group,center,.005+height/2,fixedAxis,end-start,height,.085,finish);
    else B(group,fixedAxis,.005+height/2,center,.085,height,end-start,finish);
  }
  for(const f of floors) {
    const room=group(fixed,f.x,f.y,f.z);
    slab(room,0,floorSurface,0,f.w,.265,f.d,ivory);
    const outgoing=stairs[f.id];
    for(const side of ['back','left']) {
      const back=side==='back',length=back?f.w:f.d, fixedAxis=-(back?f.d:f.w)/2;
      const height=back ? (f.id===0?2.12:2.65) : [2.85,2.31,2.56,2.18,2.44][f.id];
      const start=-length/2+(back?.0425:0);
      const finish = back ? [ivory,ivory,mint,teal,mint][f.id] : [mint,teal,teal,mint,teal][f.id];
      if(outgoing && outgoing.alongZ===back) {
        const slot=(back?outgoing.bottom[0]-f.x:outgoing.bottom[1]-f.z);
        wall(room,side,start,slot-.61,fixedAxis,height,finish);
        wall(room,side,slot+.61,length/2,fixedAxis,height,finish);
      } else wall(room,side,start,length/2,fixedAxis,height,finish);
    }
  }
  // Two separate rooms and an open landing along the front of the second floor.
  const branch=floors[1];
  const partition=group(fixed,divider.x,branch.y+.005,divider.z+.022);
  B(partition,0,.82,0,.10,1.64,divider.d-.044,red);
  B(partition,0,1.675,0,.14,.07,divider.d-.044,ink);
  if(shellOnly)return;
  for(const s of stairs){
    const flight=group(fixed);
    flight.userData.station='stair:'+s.from.id;flight.userData.floor=s.from.id;
    const count=treadCount;
    const span=Math.hypot(s.bottom[0]-s.top[0],s.bottom[1]-s.top[1]);
    for(let i=0;i<count;i++){
      const t=(i+.5)/count,top=s.from.y+(s.to.y-s.from.y)*(i+1)/count;
      const x=s.bottom[0]+(s.top[0]-s.bottom[0])*t,z=s.bottom[1]+(s.top[1]-s.bottom[1])*t;
      const w=s.alongZ?s.width:span/count,d=s.alongZ?span/count:s.width;
      slab(flight,x,top,z,w,.28,d,i===0||i===count-1?ivory:mint,s.alongZ?'x':'z');
    }
  }
  const writing=floors[0],win=group(fixed,writing.x-writing.w/2+.065,writing.y+1.86,writing.z,Math.PI/2);
  B(win,0,0,0,2.61,1.48,.095,red);B(win,0,0,.065,2.45,1.33,.045,mint);
  for(const x of [-.41,.41])B(win,x,0,.11,.045,1.32,.06,ink);
  B(win,0,-.74,.13,2.74,.08,.25);B(win,0,.71,.1,2.72,.12,.15,ink);
  const design=floors[2],rail=group(fixed,design.x-.61,design.y+2.20,design.z-design.d/2+.12);
  B(rail,0,0,0,2.25,.055,.07,ink);
  for(let i=0;i<3;i++)thumbnail(rail,(i-1)*.68,-.26,.052,.55,.41,i+2);
  const edit=floors[4],panel=group(fixed,edit.x+1.38,edit.y+1.59,edit.z-edit.d/2+.07);
  B(panel,0,0,0,.91,1.44,.06,ink);
  for(let i=0;i<5;i++) B(panel,0,-.52+i*.25,.05,.76,.07,.08,teal);
}

// The overview keeps a distinct silhouette for each workstation. Its solids are
// also the pick geometry, so clicking a low-detail prop still opens that station.
function buildBlockModels(scene){
  const shells=group(scene),base=floors.map(()=>group(scene)),middle=floors.map(()=>group(scene));
  buildArchitecture(shells,true);
  for(const part of [...shells.children]){
    const level=floors.find(f=>Math.abs(f.y-part.position.y)<.02);
    base[level.id].add(part);
  }
  scene.remove(shells);
  const tools={};
  const actions={script:'typewriter',shots:'scene-board',assets:'asset-cabinet',prompts:'storyboard-rack',video:'movie-camera',edit:'editing-screen'};
  for(const [id,s] of Object.entries(stations3)){
    const p=group(base[s.floor],s.x,s.y,s.z,s.a);p.userData.station=id;
    const tool=group(scene,s.x,s.y,s.z,s.a);tool.userData.station=id;tool.userData.action=actions[id];tools[id]=tool;
    if(id==='script'||id==='edit'){
      desk(p,s.w,s.d,.84);
      if(id==='script'){
        B(tool,-.22,1.01,.02,.94,.21,.61,ink);B(tool,-.22,1.34,-.12,.60,.46,.05,ivory,-.14);
      }else{
        B(tool,0,1.11,-.19,.15,.45,.11,ink);B(tool,0,1.48,-.19,1.2,.72,.12,ink);
        B(tool,0,1.48,-.113,1.07,.54,.02,ivory);
      }
    }else if(id==='shots'||id==='prompts'){
      const w=id==='shots'?2.48:1.8;
      for(const x of [-1,1])B(tool,x*(w/2-.12),.65,0,.12,1.3,.13,ink,-.13);
      B(tool,0,1.42,0,w,1.52,.14,ivory,-.13);
      B(tool,0,.69,.13,w+.12,.11,.24,ink);
    }else if(id==='assets'){
      B(tool,0,1,0,1.73,2,.84,ivory);
      B(tool,0,1.31,.432,1.43,.073,.025,ink);B(tool,0,.63,.432,1.43,.073,.025,ink);
    }else{
      B(p,0,.12,0,4.48,.23,2.4,ivory);B(p,0,1.43,-.84,4.05,2.31,.11,ivory);
      tripod(tool,-1.23,.24,.43,.96);B(tool,-1.23,1.34,.43,.52,.38,.42,ink);
      for(const x of [-1.39,-1.09])C(tool,x,1.61,.43,.29,.13,.29,ink,Math.PI/2);
    }
  }
  // At middle distances the secondary furniture reads as mass and proportion.
  const heights={bookcase:1.36,writingChair:.52,cardFile:1.18,wardrobe:1.85,flatFile:.88,cameraCart:1.02,listeningBench:.62,soundRack:1.50};
  for(const [id,prop] of Object.entries(furnishings)){
    const piece=group(middle[prop.floor],prop.x,prop.y,prop.z,prop.a);
    piece.userData.station=prop.station;
    const h=heights[id];B(piece,0,h/2,0,prop.w,h,prop.d,ivory);
    if(id==='writingChair'||id==='listeningBench')B(piece,0,h+.2,-prop.d*.42,prop.w,.40,.10,ivory);
  }
  base.forEach(batch);middle.forEach(batch);
  for(const [id,tool] of Object.entries(tools)){batch(tool);base[stations3[id].floor].add(tool)}
  return {base,middle,tools};
}
export function model(scene){
 const fixed=group(scene),stations={};
 buildArchitecture(fixed);
 wallArt(fixed);
 furnishRooms(fixed);
 const showPrints=installPrints(scene);
 for(const [id,s] of Object.entries(stations3)){const p=group(fixed,s.x,s.y,s.z,s.a);p.userData.station=id;stations[id]=p}
 const sw=stations.script;
 desk(sw,2.7,1,.83);
 function focalGroup(id){
   const station=stations3[id],part=group(scene,station.x,station.y,station.z,station.a);
   part.userData.station=id;return part;
 }
 const machine=focalGroup('script');
 machine.userData.action='typewriter';
 B(machine,-.22,.99,.02,.91,.18,.61,gray);
 B(machine,-.22,1.175,-.09,.85,.19,.29,pale);
 B(machine,-.22,1.42,-.14,.58,.46,.035,ivory,-.14);
 for(let row=0;row<4;row++)line(machine,[[-.41,1.31+row*.055,-.10],[-.13,1.31+row*.055,-.10]],gray);
 batch(machine);
 const machineOutline=machine.children.find(item=>item.isLineSegments2 && item.material===mats.get(ink));
 const normalOutline=machineOutline.material;
 const selectedOutline=normalOutline.clone();
 selectedOutline.color.setHex(0xffff00);
 selectedOutline.linewidth=4;
 const keyGroup=focalGroup('script');keyGroup.userData.action='typewriter';
 for(let i=0;i<7;i++)for(let j=0;j<3;j++)C(keyGroup,-.52+i*.101,1.105,.10+j*.087,.064,.037,.064,ink).userData.action='typewriter';
 batch(keyGroup);
 for(let i=0;i<3;i++)B(sw,.74,.935+i*.033,.14,.48,.03,.55,i%2?mid:pale);
 plant(sw,-1.04,.9,-.17,.85);
 const shot=stations.shots,planningBoard=focalGroup('shots');planningBoard.userData.action='scene-board';
 const board=easel(planningBoard,2.5,2.27);for(let j=0;j<3;j++){const x=-.77+j*.77;B(board,x,.08,.105,.62,.95,.025);B(board,x,.54,.13,.17,.095,.034,gray);for(let k=0;k<4;k++)line(board,[[x-.20,.36-k*.14,.123],[x+.19-(k%2)*.085,.36-k*.14,.123]],gray)}B(shot,0,.57,.35,2.52,.11,.58,pale);
 batch(planningBoard);
 const cabinet=focalGroup('assets'),cab=focalGroup('assets');stations.assets=cab;cabinet.userData.action=cab.userData.action='asset-cabinet';B(cabinet,0,1,-.28,1.72,2.0,.15,pale);for(const x of [-.82,.82])B(cabinet,x,1.02,.02,.1,2.01,.83,pale);
 for(const y of [.10,.67,1.32])B(cabinet,0,y,.02,1.54,.075,.82,red);
 B(cabinet,0,2.063,0,1.77,.075,.89,red);B(cabinet,-.02,1.32,.02,.07,1.35,.8);batch(cabinet);
 S(cab,-.4,1.74,.05,.27,.34,.29);C(cab,-.4,1.47,.05,.35,.17,.3);C(cab,.42,1.55,.03,.23,.37,.23);shape(cab,cone,.42,1.82,.03,.35,.18,.35,ink);
 for(let j=0;j<4;j++)B(cab,.15+j*.14,.93,.04,.1,.4+j%2*.08,.42,j%2?mid:pale);
 const drawer=group(scene,stations3.assets.x,stations3.assets.y,stations3.assets.z,stations3.assets.a);drawer.userData.station='assets';drawer.userData.action='asset-cabinet';const tray=group(drawer);tray.userData.station='assets';tray.userData.action='asset-cabinet';B(tray,0,.20,.02,1.48,.08,.7);B(tray,0,.39,.39,1.54,.44,.09,red);B(tray,0,.4,.48,.35,.065,.06,ink);for(const x of [-.72,.72])B(tray,x,.3,.03,.055,.16,.65);B(tray,.24,.31,.04,.35,.15,.36,mid);C(tray,-.32,.36,.07,.18,.25,.18);batch(tray);
 const storyboard=focalGroup('prompts');storyboard.userData.action='storyboard-rack';
 const story=easel(storyboard,1.78,2.12);for(let j=0;j<2;j++)for(let k=0;k<3;k++)thumbnail(story,-.40+j*.80,.46-k*.45,.11,.68,.35,k*2+j);B(story,0,.78,.1,.41,.09,.065,mid);
 const vid=stations.video;B(vid,0,.12,0,4.48,.23,2.4,mint);B(vid,0,.09,1.325,3.90,.17,.25);B(vid,0,1.44,-.84,4.05,2.31,.09,mint);const backZ=-.78;
 for(const x of [-2.02,2.02]){C(vid,x,1.5,-.75,.065,2.53,.065,gray);for(let j=0;j<3;j++)B(vid,x+(j-1)*.09,1.53,-.68+j*.014,.088,2.13,.10,j%2?pale:ivory)}B(vid,0,2.71,-.75,4.19,.075,.09,ink);
 const cameraRig=focalGroup('video');cameraRig.userData.action='movie-camera';
 tripod(cameraRig,-1.23,.24,.43,.96);B(cameraRig,-1.23,1.33,.43,.49,.33,.36,ink);for(const x of [-1.39,-1.11])C(cameraRig,x,1.59,.43,.27,.12,.27,mid,Math.PI/2);C(cameraRig,-1.23,1.34,.66,.21,.22,.21,gray,Math.PI/2);batch(cameraRig);
 tripod(vid,1.52,.24,.51,1.13);B(vid,1.52,1.45,.51,.43,.40,.29,ink);
 const lamp=group(scene,stations3.video.x+1.52,stations3.video.y+1.45,stations3.video.z+.68);lamp.userData.station='video';C(lamp,0,0,0,.34,.06,.34,ink,Math.PI/2);batch(lamp);
 const ed=stations.edit;desk(ed,2.18,1.2,.85);const monitor=focalGroup('edit');monitor.userData.action='editing-screen';B(monitor,-.08,.97,-.15,.5,.06,.29,mid);B(monitor,-.08,1.13,-.15,.07,.32,.07,ink);B(monitor,-.08,1.47,-.19,1.20,.69,.105,ink);B(monitor,-.08,1.47,-.127,1.11,.57,.02);photo(monitor,-.08,1.54,-.107,1.07,.34,1);for(let i=0;i<3;i++)B(monitor,-.41+i*.34,1.28,-.105,.30,.063,.018,i%2?mid:gray);batch(monitor);B(ed,0,.937,.23,.74,.035,.24,mid);for(let i=0;i<6;i++)line(ed,[[-.29+i*.125,.957,.14],[-.29+i*.125,.957,.32]],gray);
 // Subtle corner foliage, set dressing that does not compete with the workstations.
 const shelf=group(fixed,stations3.assets.x,stations3.assets.y+2.39,floors[1].z-floors[1].d/2+.13);
 B(shelf,0,0,0,2.14,.075,.26,red);
 for(let i=0;i<5;i++)B(shelf,-.70+i*.17,.23,.01,.13,.37+i%2*.1,.18,i%2?mint:ivory);
 plant(shelf,.62,.05,0,.58);
 dressStudio(fixed,stations,story,backZ);
 batch(storyboard);batch(cab);
 // Keep instancing local to a floor so close-ups can cull distant rooms and their ink.
 const parts=[...fixed.children],levels=floors.map(()=>group(fixed)),flights=[];
 for(const part of parts){
   const distance=f=>Math.hypot(part.position.x-f.x,part.position.z-f.z);
   const level=part.userData.floor??floors.reduce((a,b)=>distance(a)<=distance(b)?a:b).id;
   if(part.userData.station?.startsWith('stair:')){flights[level]=part;batch(part)}
   else levels[level].add(part);
 }
 levels.forEach(batch);
 const actor=group(scene),body=group(actor);actor.scale.setScalar(1.09);B(body,0,.64,0,.37,.42,.24,red);S(body,0,.99,.006,.33,.37,.31);C(body,0,1.16,0,.40,.085,.37,gray);C(body,0,1.22,-.025,.32,.11,.29,pale);B(body,0,.67,-.16,.27,.30,.10,mid);for(const x of [-.075,.075])S(body,x,1.01,.151,.034,.039,.023,ink);batch(body);
 const arms=[-.21,.21].map(x=>{
   const arm=group(body,x,.82,0);
   B(arm,0,-.12,0,.11,.24,.13,red);B(arm,0,-.27,.018,.10,.12,.11,pale);
   batch(arm);return arm;
 });
 const card=group(arms[0],0,-.34,.04);B(card,0,0,0,.23,.035,.18,ivory);batch(card);card.visible=false;
 const pencil=group(arms[1],0,-.33,0);rod(pencil,[0,0,-.05],[0,-.06,.17],.023,red);batch(pencil);pencil.visible=false;
 const legs=[-.10,.10].map(x=>{let g=group(actor,x,.47,0);B(g,0,-.18,0,.13,.35,.15,gray);B(g,0,-.410,.035,.15,.11,.22,ink);batch(g);return g});
 // The ink under the yellow stroke keeps the target readable on light walls.
 const border=normalOutline.clone();border.color.setHex(0x171b19);border.linewidth=7;
 const blocks=buildBlockModels(scene);
 const signals=new Map();
 function register(id,stroked,movers=stroked){
   const proxy=blocks.tools[id];
   const lines=[...stroked,proxy].flatMap(part=>part.children.filter(o=>o.material===normalOutline));
   const outlines=lines.map(line=>{
     const edge=new LineSegments2(line.geometry,border);
     edge.renderOrder=2;edge.visible=false;line.parent.add(edge);return edge;
   });
   signals.set(id,{lines,outlines,movers:[...movers,proxy].map(o=>({o,x:o.position.x,z:o.position.z}))});
 }
 register('script',[machine],[machine,keyGroup]);
 register('shots',[planningBoard]);
 register('assets',[cabinet,tray],[cabinet,drawer,cab]);
 register('prompts',[storyboard]);register('video',[cameraRig]);register('edit',[monitor]);
 let active=null,elapsed=0;
 function offsetSignal(amount){
   if(!active)return;
   const station=stations3[active];
   for(const {o,x,z} of signals.get(active).movers){
     o.position.x=x+Math.cos(station.a)*amount;o.position.z=z-Math.sin(station.a)*amount;
   }
 }
 function highlightStation(id){
   offsetSignal(0);
   active=id;elapsed=0;
   for(const [station,signal] of signals){
     const selected=id===station;
     signal.lines.forEach(line=>{line.material=selected?selectedOutline:normalOutline;line.renderOrder=selected?3:2});
     signal.outlines.forEach(edge=>edge.visible=selected);
   }
 }
 function advanceSignal(dt,reduced){
   if(!active)return false;
   const previous=elapsed;
   if(reduced){elapsed=0;if(previous===0)return false;offsetSignal(0);return true}
   // Three small oscillations per burst, separated by a readable pause.
   const burst=.98,period=2.75;
   elapsed=(elapsed+dt)%period;
   if(previous>=burst&&elapsed>=burst)return false;
   const t=Math.min(1,elapsed/burst);
   offsetSignal(t===1?0:.082*Math.sin(6*Math.PI*t)*Math.sin(Math.PI*t));
   return true;
 }
 // Locked rooms use the same instanced solids. Ink and poster ink return at unlock.
 const roomParts=[[levels[0],machine,keyGroup],[levels[1],planningBoard,cabinet,cab,drawer],[levels[2],storyboard],[levels[3],cameraRig,lamp],[levels[4],monitor]];
 const rasterBlock={value:2};
 const setRasterScale=physicalBlock=>{rasterBlock.value=physicalBlock};
 const fades=floors.map(f=>{
   const entry=stairs[f.id-1];
   return new T.ShaderMaterial({
     uniforms:{
       rasterBlock,
       frontCorner:{value:new T.Vector3(f.x+f.w/2,f.y,f.z+f.d/2)},
       roomSize:{value:new T.Vector2(f.w,f.d)},
       entryAxis:{value:entry&&!entry.alongZ?new T.Vector2(.58,.42):new T.Vector2(.18,.82)},
       frontDensity:{value:0}
     },
     vertexShader:`varying vec3 roomPoint;varying float faceDensity;uniform vec3 frontCorner;uniform vec2 roomSize;
       void main(){
         mat4 world=modelMatrix*instanceMatrix;
         vec4 p=world*vec4(position,1.);
         roomPoint=vec3((frontCorner.xz-p.xz)/roomSize,(p.y-frontCorner.y)/2.8);
         vec3 face=abs(normalize(mat3(world)*normal));
         faceDensity=clamp(dot(face,vec3(.44,1.,.67)),.44,1.);
         gl_Position=projectionMatrix*viewMatrix*p;
       }`,
     fragmentShader:`varying vec3 roomPoint;varying float faceDensity;uniform vec2 roomSize;uniform vec2 entryAxis;uniform float frontDensity;uniform float rasterBlock;
       float bayerDigit(vec2 cell){
         vec2 bit=mod(cell,2.);
         return 2.*bit.x+3.*bit.y-4.*bit.x*bit.y;
       }
       void main(){
         vec3 room=clamp(roomPoint,0.,1.);
         float depth=smoothstep(0.,1.,dot(room.xy,entryAxis));
         float fade=mix(1.,.36,depth)*mix(1.,.81,room.z);
         float density=frontDensity*fade*faceDensity;
         // Short registration marks on the deck perimeter and the back corner
         // keep the two walls and floor legible through the sparse dot field.
         vec2 metres=roomPoint.xy*roomSize;
         vec2 edge=min(abs(metres),abs(roomSize-metres));
         float height=roomPoint.z*2.8;
         float deck=max(min(edge.x,edge.y),abs(height));
         float corner=max(abs(roomSize.x-metres.x),abs(roomSize.y-metres.y));
         float distanceToEdge=min(deck,corner);
         float along=corner<deck?height:(edge.x<edge.y?metres.y:metres.x);
         float pixel=clamp(fwidth(distanceToEdge),.015,.12);
         float stroke=1.-smoothstep(.045,.06+pixel,distanceToEdge);
         float dashHalf=.06+.65*frontDensity*sqrt(fade);
         float dash=1.-smoothstep(dashHalf,dashHalf+.07,abs(fract(along/.88+.5)-.5));
         vec2 cell=floor(gl_FragCoord.xy/rasterBlock);
         float rank=(64.*bayerDigit(cell)+16.*bayerDigit(floor(cell*.5))+
                      4.*bayerDigit(floor(cell*.25))+bayerDigit(floor(cell*.125))+.5)/256.;
         float paper=max(step(rank,density),stroke*dash);
         gl_FragColor=vec4(vec3(paper),1.);
       }`
   });
 });
 const arrows=surfaceArrows(scene,flights);
 let detail=-1;
 function setDetail(next){
   if(detail===next)return;
   detail=next;
   for(let i=0;i<floors.length;i++){
     for(const part of roomParts[i])part.visible=detail===2;
     blocks.base[i].visible=detail<2;blocks.middle[i].visible=detail===1;
   }
   for(const flight of flights)for(const edge of flight.children)if(edge.isLineSegments2)edge.visible=detail!==0;
   showPrints(detail===2?shown:-1);
 }
 const original=new Map();let shown=-1;
 const extension=flights.map(()=>1);
 function setLevel(level,animate){
   if(shown===level)return;
   roomParts.forEach((parts,i)=>{
     // Still-locked rooms move one step closer whenever a lower floor opens.
     if(i>level)fades[i].uniforms.frontDensity.value=.19*Math.pow(.64,i-level-1);
     if((i>shown)===(i>level)&&shown>=0)return;
     for(const part of [...parts,blocks.base[i],blocks.middle[i]])part.traverse(o=>{
       if(o.isInstancedMesh){
         if(!original.has(o))original.set(o,o.material);
         o.material=i>level?fades[i]:original.get(o);
       }else if(o.isLineSegments2&&o.userData.lockVisibility===undefined&&i>level){
         o.userData.lockVisibility=o.visible;o.visible=false;
       }else if(o.isLineSegments2&&i<=level&&o.userData.lockVisibility!==undefined){o.visible=o.userData.lockVisibility;delete o.userData.lockVisibility}
     });
   });
   flights.forEach((flight,i)=>{
     flight.visible=i<level;
     if(!animate||shown<0||i>=level)extension[i]=i<level?1:0;
   });
   shown=level;arrows.setLevel(level);showPrints(detail===2?level:-1);moveStairs(0);
 }
 function moveStairs(dt){
   let moving=false;
   flights.forEach((flight,i)=>{
     if(!flight.visible)return;
     if(extension[i]<1){extension[i]=Math.min(1,extension[i]+dt*2.3);moving=true}
     const k=.02+.98*(1-(1-extension[i])**2),s=stairs[i];
     flight.scale.set(s.alongZ?1:k,k,s.alongZ?k:1);
     flight.position.set(s.bottom[0]*(1-flight.scale.x),s.from.y*(1-k),s.bottom[1]*(1-flight.scale.z));
   });return moving;
 }
 const actorTargets=[];
 actor.traverse(o=>{if(o.isInstancedMesh){o.userData.actor=true;actorTargets.push(o)}});
 return {actor,legs,body,arms,card,pencil,arrows,highlightStation,advanceSignal,setLevel,setDetail,setRasterScale,moveStairs,targets:[...actorTargets.filter(o=>o.parent!==card&&o.parent!==pencil),...[...blocks.base,...blocks.middle,...Object.values(blocks.tools),...levels,...flights,tray,machine,keyGroup,planningBoard,cabinet,cab,storyboard,cameraRig,monitor].flatMap(group=>group.children.filter(mesh=>mesh.isInstancedMesh))],tagPosition:id=>{const s=stations3[id];return new T.Vector3(s.x,s.y+s.tag+.22,s.z)}};
}
