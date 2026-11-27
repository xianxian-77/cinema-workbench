import {floors,stations3,stairs,sector} from './layout.js';
import {stations} from './stations.js';

const levels=floors.map(f=>stations.filter(s=>stations3[s.id].floor===f.id));
export function destinationAcrossStair(index,feet,point) {
  const staircase=stairs[index], location=sector(feet);
  if(!staircase||!location)return null;
  const up=location.floor ? location.floor.id<=index :
    location.stair===staircase ? sector(point)?.t>=location.t : location.stair.from.id<=index;
  const options=levels[up?index+1:index];
  const landing=up?staircase.top:staircase.bottom;
  return options.reduce((closest,s)=>{
    const distance=id=>Math.hypot(stations3[id].foot[0]-landing[0],stations3[id].foot[1]-landing[1]);
    return distance(s.id)<distance(closest.id)?s:closest;
  }).id;
}

// Integer-grid silhouettes match the pieces of furniture that open each workstation.
const glyphs={
  script:'M5 0h14v8h2v3h2v3h1v5H0v-5h1v-3h2V8h2z M7 2v6h10V2z M9 3h6v1H9z M9 5h4v1H9z M5 10v2h2v-2zm4 0v2h2v-2zm4 0v2h2v-2zm4 0v2h2v-2z M4 14v1h3v-1zm5 0v1h6v-1zm8 0v1h3v-1z',
  shots:'M1 3h22v13H13v2h4v2H7v-2h4v-2H1z M3 5v9h18V5z M4 7h4v5H4z M10 7h4v5h-4z M16 7h4v5h-4z M6 0h2v4H6zm10 0h2v4h-2z',
  assets:'M2 0h20v19h-2v1h-3v-1H7v1H4v-1H2z M4 2v8h16V2z M5 6h2v3H5zm3-2h2v5H8zm5 1h4v1h1v3h-6V6h1z M4 12v5h16v-5z M9 13h6v2H9z',
  prompts:'M1 1h22v15H13v1h3v1h3v2h-4v-1h-2v1h-2v-1H9v1H5v-2h3v-1h3v-1H1z M3 3v4h8V3zm10 0v4h8V3zM3 9v5h8V9zm10 0v5h8V9z M5 5h2v1H5zm10 5h3v2h-3z',
  video:'M2 0h5v1h1v4H7v1H2V5H1V1h1zm8 0h5v1h1v4h-1v1h-5V5H9V1h1z M1 7h15v2h2V8h2V7h3v8h-3v-1h-2v-1h-2v2h-5v1h2v1h2v2h2v1h-4v-2h-2v-1H9v3H7v-3H6v1H4v2H1v-2h2v-1h2v-2H1z',
  edit:'M0 1h24v14H13v2h5v2H6v-2h5v-2H0z M2 3v10h20V3z M4 5h6v2H4zm8 0h6v2h-6zM6 9h7v2H6zm9 0h5v2h-5z'
};
function pixelSvg(viewBox,cls,path){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox',viewBox);svg.setAttribute('class',cls);
  svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');
  const shape=document.createElementNS(svg.namespaceURI,'path');
  shape.setAttribute('d',path);shape.setAttribute('fill-rule','evenodd');svg.append(shape);
  return svg;
}
export function floorLift(nav,go){
  const rail=pixelSvg('0 0 500 104','lift-rail','');
  rail.replaceChildren();
  const route=[
    ['shots','M50 52H100V25H150'],['assets','M50 52H100V79H150'],
    ['prompts','M150 25H200V52H250'],['prompts','M150 79H200V52H250'],
    ['video','M250 52H350'],['edit','M350 52H450']
  ];
  for(const [destination,d] of route){
    const path=document.createElementNS(rail.namespaceURI,'path');path.setAttribute('d',d);
    const runner=path.cloneNode();runner.classList.add('lift-runner');runner.dataset.route=destination;
    const halo=path.cloneNode();halo.classList.add('lift-rail-underlay');
    rail.append(halo,path,runner);
  }
  rail.setAttribute('preserveAspectRatio','none');nav.append(rail);
  const buttons=new Map();
  for(const station of stations){
    const id=station.id,button=document.createElement('button'),label=document.createElement('span');
    button.type='button';button.dataset.station=id;label.textContent=station.title;
    button.append(pixelSvg('0 0 24 20','lift-icon',glyphs[id]),label);
    button.onclick=()=>go(id);buttons.set(id,button);nav.append(button);
  }
  let last;
  return function update(height,feet){
    const level=levels[Math.round(height/floors[1].y)];
    const distance=station=>{
      const [x,z]=stations3[station.id].foot;
      return (feet[0]-x)**2+(feet[1]-z)**2;
    };
    const current=level.reduce((closest,s)=>distance(s)<distance(closest)?s:closest).id;
    if(current===last)return;
    buttons.get(last)?.removeAttribute('aria-current');
    buttons.get(current)?.setAttribute('aria-current','location');last=current;
  };
}
